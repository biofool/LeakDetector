import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import request from 'supertest';

const queueMock = jest.fn<(client: unknown, item: Record<string, unknown>) => Promise<void>>();
queueMock.mockResolvedValue(undefined);
let zoneExists = true;
let pointZone: null | { id: number } = { id: 3 };
let volunteerRow: Record<string, unknown>;
const insertSql: string[] = [];

const queryMock = jest.fn(async (text: string, params?: unknown[]) => {
  if (text.includes('SELECT 1 FROM council_zones')) return { rows: zoneExists ? [{ '?column?': 1 }] : [] };
  if (text.startsWith('INSERT INTO volunteers')) {
    insertSql.push(text);
    return { rows: [volunteerRow] };
  }
  if (text.includes('FROM council_zones z JOIN councils')) {
    return { rows: [{ id: 3, name: 'Citywide', council: 'Demo Council' }] };
  }
  return { rows: [], rowCount: 1 };
});

jest.unstable_mockModule('../../src/db.js', () => ({
  query: queryMock,
  pool: {},
  withTx: jest.fn(),
}));
jest.unstable_mockModule('../../src/services/zones.js', () => ({
  zoneForPoint: async () => pointZone,
}));
jest.unstable_mockModule('../../src/services/outbox.js', () => ({
  queue: queueMock,
  send: jest.fn(),
  emailConfigured: () => false,
}));

const { createApp } = await import('../../src/app.js');
const app = createApp();
const body = {
  name: 'A Volunteer', email: 'vol@example.nz', council_zone_id: 3,
  help_types: ['routing'], consent: true,
};

beforeEach(() => {
  zoneExists = true;
  pointZone = { id: 3 };
  volunteerRow = { id: 9, council_zone_id: 3, unsubscribe_token: '00000000-0000-4000-8000-000000000000', verified: false };
  insertSql.length = 0;
  queueMock.mockClear();
  queryMock.mockClear();
});

describe('volunteer signup characterization (RR-LD-021)', () => {
  it('requires consent and at least one valid help type', async () => {
    for (const patch of [{ consent: false }, { help_types: [] }, { help_types: ['everything'] }]) {
      const res = await request(app).post('/api/v1/volunteers').send({ ...body, ...patch });
      expect(res.status).toBe(400);
    }
  });

  it('validates council_zone_id or auto-detects a zone from NZ coordinates', async () => {
    zoneExists = false;
    const unknown = await request(app).post('/api/v1/volunteers').send(body);
    expect(unknown.status).toBe(422);
    expect(unknown.body.error.code).toBe('unknown_zone');

    pointZone = null;
    const outside = await request(app).post('/api/v1/volunteers').send({ ...body, council_zone_id: undefined, lat: -41.29, lng: 174.78 });
    expect(outside.status).toBe(422);
    expect(outside.body.error.code).toBe('outside_service_area');
  });

  it('uses an upsert that updates details without re-activating the row', async () => {
    const res = await request(app).post('/api/v1/volunteers').send(body);
    expect(res.status).toBe(201);
    expect(insertSql[0]).toContain('ON CONFLICT (lower(email), council_zone_id) DO UPDATE');
    expect(insertSql[0]).not.toMatch(/SET[^]*active\s*=\s*true/);
    expect(insertSql[0]).not.toMatch(/SET[^]*verified\s*=\s*true/);
  });

  it('returns the same shape for new and existing emails and queues a day-capped verify email', async () => {
    const first = await request(app).post('/api/v1/volunteers').send(body);
    const second = await request(app).post('/api/v1/volunteers').send(body);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(first.body).toEqual({ ok: true, council_zone: { id: 3, name: 'Citywide', council: 'Demo Council' } });

    const verifyItems = queueMock.mock.calls.map((c) => c[1]).filter((i) => i.template === 'volunteer_verify');
    expect(verifyItems).toHaveLength(2);
    expect(verifyItems[0].dedupe_key).toMatch(/^volunteer_verify:9:\d{4}-\d{2}-\d{2}$/);
    expect(verifyItems[0].payload).toMatchObject({ zone: 'Citywide' });
    expect(String((verifyItems[0].payload as Record<string, unknown>).unsubscribe_url)).toContain('/unsubscribe?token=');
  });
});
