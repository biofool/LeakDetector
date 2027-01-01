// backend/tests/importzones.test.ts — zone import regression (#76): zones
// must be named after their council so alert templates identify the place.
import { afterAll, describe, expect, it } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { pool } from '../src/db.js';
import { TEST_DB_URL } from './globalSetup.js';

afterAll(() => pool.end());

describe('import-zones', () => {
  it('names each zone after its council, not "All areas"', () => {
    execFileSync('npx', ['tsx', 'scripts/import-zones.ts', 'tests/fixtures/two-councils.geojson'],
      { env: { ...process.env, DATABASE_URL: TEST_DB_URL }, stdio: 'pipe' });
    return pool.query(
      `SELECT c.name AS council, z.name AS zone FROM council_zones z
       JOIN councils c ON c.id = z.council_id
       WHERE c.name IN ('Alpha District Council', 'Beta City Council')`,
    ).then(({ rows }) => {
      expect(rows.length).toBe(2);
      for (const r of rows) expect(r.zone).toBe(r.council);
    }).finally(async () => {
      // shared test DB — remove the fixture rows so no other suite's
      // report can land in these zones
      await pool.query(
        `DELETE FROM council_zones WHERE council_id IN
           (SELECT id FROM councils WHERE name IN ('Alpha District Council', 'Beta City Council'))`,
      );
      await pool.query(
        `DELETE FROM councils WHERE name IN ('Alpha District Council', 'Beta City Council')`,
      );
    });
  }, 30000);
});
