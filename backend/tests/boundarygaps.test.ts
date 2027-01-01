// backend/tests/boundarygaps.test.ts — boundary-gap regression (#79): a
// point in a thin simplification gap near a shared border is assigned to the
// nearest council instead of rejected with 422.
import { afterAll, describe, expect, it } from '@jest/globals';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db.js';

const app = createApp();
afterAll(() => pool.end());

// Remote empty corner of the coordinate envelope — no other test fixture uses
// 178.x/-37.x on the shared test DB.
const WEST = 'SRID=4326;MULTIPOLYGON(((178.0 -37.2, 178.1 -37.2, 178.1 -37.0, 178.0 -37.0, 178.0 -37.2)))';
const EAST = 'SRID=4326;MULTIPOLYGON(((178.1005 -37.2, 178.2 -37.2, 178.2 -37.0, 178.1005 -37.0, 178.1005 -37.2)))';
const GAP_POINT = { lat: -37.1, lng: 178.10025 }; // ~22 m from either boundary
const NAMES = ['Gap West District', 'Gap East District'];

describe('boundary gaps', () => {
  it('assigns a report in a thin shared-border gap to the nearest council', async () => {
    const councilIds: number[] = [];
    const zoneIds: number[] = [];
    let reportId: number | null = null;
    try {
      for (const [name, geom] of [[NAMES[0], WEST], [NAMES[1], EAST]] as const) {
        const { rows: council } = await pool.query(
          'INSERT INTO councils (name) VALUES ($1) RETURNING id',
          [name],
        );
        councilIds.push(council[0].id);
        const { rows: zone } = await pool.query(
          `INSERT INTO council_zones (council_id, name, boundary)
           VALUES ($1, $2, ST_GeomFromEWKT($3)) RETURNING id`,
          [council[0].id, name, geom],
        );
        zoneIds.push(zone[0].id);
      }

      const res = await request(app)
        .post('/api/v1/reports')
        .field('category', 'road').field('severity', 'minor')
        .field('lat', String(GAP_POINT.lat)).field('lng', String(GAP_POINT.lng));
      expect(res.status).toBe(201);
      reportId = res.body.id;
      expect(NAMES).toContain(res.body.council_zone.council);
    } finally {
      if (reportId) await pool.query('DELETE FROM reports WHERE id = $1', [reportId]);
      if (zoneIds.length) await pool.query('DELETE FROM council_zones WHERE id = ANY($1::int[])', [zoneIds]);
      if (councilIds.length) await pool.query('DELETE FROM councils WHERE id = ANY($1::int[])', [councilIds]);
    }
  });
});
