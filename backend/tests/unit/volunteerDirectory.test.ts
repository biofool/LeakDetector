import { describe, expect, it, jest } from '@jest/globals';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { config } from '../../src/config.js';

let userRow: Record<string, unknown>;
const volunteerQueries: { text: string; params: unknown[] }[] = [];

const queryMock = jest.fn(async (text: string, params?: unknown[]) => {
  if (text.includes('FROM users')) return { rows: [userRow] };
  if (text.includes('FROM volunteers v')) {
    volunteerQueries.push({ text, params: params ?? [] });
    return {
      rows: [{
        id: 9, name: 'A Volunteer', email: 'vol@example.nz', help_types: ['routing'], note: null,
        active: true, verified: true, created_at: '2026-01-01T00:00:00Z',
        zone_id: 3, zone_name: 'Citywide', council_id: 1, council_name: 'Demo Council',
      }],
    };
  }
  return { rows: [], rowCount: 0 };
});

jest.unstable_mockModule('../../src/db.js', () => ({
  query: queryMock,
  pool: {},
  withTx: jest.fn(),
}));

const { createApp } = await import('../../src/app.js');
const app = createApp();
const tokenFor = (sub: string) => jwt.sign({}, config.jwtSecret, { subject: sub });

describe('volunteer directory characterization (RR-LD-023)', () => {
  it('rejects anonymous callers', async () => {
    const res = await request(app).get('/api/v1/volunteers');
    expect(res.status).toBe(401);
    expect(volunteerQueries).toHaveLength(0);
  });

  it('scopes council staff to their own council and returns staff-only contact details', async () => {
    userRow = { role: 'council_staff', council_id: 1, display_name: 'Staff' };
    volunteerQueries.length = 0;
    const res = await request(app).get('/api/v1/volunteers').set('Authorization', `Bearer ${tokenFor('u1')}`);
    expect(res.status).toBe(200);
    expect(volunteerQueries[0].text).toContain('WHERE c.id = $1');
    expect(volunteerQueries[0].params).toEqual([1]);
    expect(res.body.results[0]).toMatchObject({
      id: 9, name: 'A Volunteer', email: 'vol@example.nz', help_types: ['routing'],
      active: true, verified: true,
      council_zone: { id: 3, name: 'Citywide', council: 'Demo Council' },
    });
  });

  it('lets platform_admin filter by council_id and council_zone_id', async () => {
    userRow = { role: 'platform_admin', council_id: null, display_name: 'Admin' };
    volunteerQueries.length = 0;
    const res = await request(app).get('/api/v1/volunteers?council_id=2&council_zone_id=5').set('Authorization', `Bearer ${tokenFor('u2')}`);
    expect(res.status).toBe(200);
    expect(volunteerQueries[0].text).toContain('c.id = $1');
    expect(volunteerQueries[0].text).toContain('z.id = $2');
    expect(volunteerQueries[0].params).toEqual([2, 5]);
  });
});
