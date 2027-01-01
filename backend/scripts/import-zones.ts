// backend/scripts/import-zones.ts — load council-zone polygons from GeoJSON.
//
//   npm run zones            # uses backend/data/zones/ta-2026-clipped.geojson
//   tsx scripts/import-zones.ts <file.geojson> [--tolerance 0.001]
//
// Default file: Stats NZ "Territorial Authority 2026 (clipped)", already
// coverage-simplified by scripts/simplify-zones-coverage.py. Imports are exact
// by default — per-polygon simplification is opt-in because it reopens shared
// border gaps (#79). One council row is created per territorial authority;
// alert_emails start empty. Idempotent: ON CONFLICT refreshes the boundary.
import { readFileSync } from 'node:fs';
import { pool } from '../src/db.js';

const file = process.argv[2] ?? 'data/zones/ta-2026-clipped.geojson';
const tolIdx = process.argv.indexOf('--tolerance');
const tolerance = tolIdx > 0 ? Number(process.argv[tolIdx + 1]) : 0;
if (!Number.isFinite(tolerance) || tolerance < 0) {
  console.error('--tolerance must be a non-negative number (degrees; ~0.0005 ≈ 50 m)');
  process.exit(1);
}

interface Feature {
  properties: Record<string, unknown>;
  geometry: unknown;
}

async function main() {
  const fc = JSON.parse(readFileSync(file, 'utf8')) as { features: Feature[] };
  if (!fc.features?.length) throw new Error(`${file}: no features`);
  console.log(`importing ${fc.features.length} zones from ${file} (${tolerance > 0 ? `per-polygon simplify tolerance ${tolerance}°` : 'exact geometry'})`);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let imported = 0;
    for (const f of fc.features) {
      const name = String(f.properties.TA2026_V1_00_NAME ?? f.properties.name ?? '');
      if (!name || name === 'Area Outside Territorial Authority') continue;
      const { rows } = await client.query(
        `SELECT ST_IsValid(g) AS valid, ST_NPoints(g) AS npts
         FROM (SELECT CASE WHEN $2 > 0
               THEN ST_SimplifyPreserveTopology(ST_GeomFromGeoJSON($1), $2)
               ELSE ST_GeomFromGeoJSON($1) END AS g) s`,
        [JSON.stringify(f.geometry), tolerance],
      );
      if (!rows[0].valid) {
        console.warn(`  SKIP ${name}: simplified geometry invalid`);
        continue;
      }
      const { rows: council } = await client.query(
        `INSERT INTO councils (name) VALUES ($1)
         ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
        [name],
      );
      // Zone is named after the council, not 'All areas': one zone covers the
      // whole council, and the alert templates use zone.name as the place, so
      // the name must identify the council (#76).
      const geomSql = `CASE WHEN $3 > 0
        THEN ST_SimplifyPreserveTopology(ST_GeomFromGeoJSON($2), $3)
        ELSE ST_GeomFromGeoJSON($2) END`;
      await client.query(
        `INSERT INTO council_zones (council_id, name, boundary)
         SELECT $1, $4, ${geomSql}
         ON CONFLICT (council_id, name) DO UPDATE
           SET boundary = ${geomSql}`,
        [council[0].id, JSON.stringify(f.geometry), tolerance, name],
      );
      console.log(`  ${name} — ${rows[0].npts} pts`);
      imported++;
    }
    await client.query('COMMIT');
    console.log(`done — ${imported} zones imported`);
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
