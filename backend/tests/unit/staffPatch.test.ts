import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { config } from '../../src/config.js';

const queueMock = jest.fn<(client: unknown, item: Record<string, unknown>) => Promise<void>>();
queueMock.mockResolvedValue(undefined);

let report: Record<string, unknown>;
let userRow: Record<string, unknown>;
const clientQueries: { text: string; params: unknown[] }[] = [];

const client = {
  query: jest.fn(async (text: string, params?: unknown[]) => {
    clientQueries.push({ text, params: params ?? [] });
    if (text.startsWith('UPDATE reports SET') && text.includes('RETURNING id')) {
      return { rows: [{ id: 7 }] };
    }
    if (text.includes('SELECT id, reporter_contact, status FROM reports')) {
      return { rows: [{ id: 12, reporter_contact: 'dup@example.nz', status: 'received' }] };
    }
    if (text.includes('SELECT id FROM reports WHERE id = ANY')) return { rows: [{ id: 7 }, { id: 8 }] };
    if (text.includes('FROM reports r')) return { rows: [report] };
    if (text.includes('SELECT 1 FROM reports WHERE is_duplicate_of')) return { rows: [] };
    return { rows: [], rowCount: 1 };
  }),
};

const queryMock = jest.fn(async (text: string) => {
  if (text.includes('FROM users')) return { rows: [userRow] };
  if (text.includes('FROM reports r')) return { rows: [report] };
  if (text.includes('FROM report_photos')) return { rows: [] };
  return { rows: [], rowCount: 1 };
});

jest.unstable_mockModule('../../src/db.js', () => ({
  query: queryMock,
  pool: {},
  withTx: async (fn: (c: unknown) => Promise<unknown>) => fn(client),
}));
jest.unstable_mockModule('../../src/services/outbox.js', () => ({
  queue: queueMock,
  send: jest.fn(),
  emailConfigured: () => false,
}));

const { createApp } = await import('../../src/app.js');
const app = createApp();
const token = jwt.sign({}, config.jwtSecret, { subject: 'user-id' });

beforeEach(() => {
  userRow = { role: 'council_admin', council_id: 1, display_name: 'Staff' };
  report = {
    id: 7, council_id: 1, status: 'investigating', severity: 'minor', location_type: 'berm', category: 'berm',
    created_at: '2026-01-01T00:00:00Z', reporter_contact: 'reporter@example.nz', is_duplicate_of: null,
    council_zone_id: 3, sla_due_at: '2026-01-03T00:00:00Z', verified: false, confirmation_count: 0,
    resolved_at: null, updated_at: '2026-01-01T00:00:00Z', description: '', public_note: null,
    reporter_name: 'Reporter', gps_accuracy_m: null, lat: -41.28, lng: 174.77,
    zone_name: 'Citywide', council_name: 'Demo Council',
  };
  clientQueries.length = 0;
  queueMock.mockClear();
});

const patch = (body: unknown) => request(app).patch('/api/v1/reports/7').set('Authorization', `Bearer ${token}`).send(body);

describe('staff report mutation characterization (RR-LD-009)', () => {
  it('rejects an invalid status transition with 409 before mutation', async () => {
    report.status = 'resolved';
    const res = await patch({ status: 'received' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('invalid_transition');
    expect(clientQueries.some((q) => q.text.startsWith('UPDATE reports SET'))).toBe(false);
  });

  it('closing sets resolved_at, writes staff history, emails the reporter, and cascades duplicates', async () => {
    const res = await patch({ status: 'resolved' });
    expect(res.status).toBe(200);

    const mainUpdate = clientQueries.find((q) => q.text.startsWith('UPDATE reports SET') && !q.text.includes('WHERE is_duplicate_of'));
    expect(mainUpdate?.text).toContain('resolved_at = now()');
    const history = clientQueries.find((q) => q.text.startsWith('INSERT INTO report_status_history'));
    expect(history?.params).toEqual([7, 'investigating', 'resolved', 'user-id']);

    const cascade = clientQueries.find((q) => q.text.startsWith('UPDATE reports SET status') && q.text.includes('WHERE id = ANY'));
    expect(cascade?.params?.[0]).toBe('resolved');
    expect(cascade?.params?.[1]).toEqual([12]);
    // #77: the duplicate's history row must record its pre-update status,
    // not resolved -> resolved.
    const dupHistory = clientQueries.filter((q) => q.text.startsWith('INSERT INTO report_status_history'))
      .find((q) => q.params?.[0] === 12);
    expect(dupHistory?.params).toEqual([12, 'received', 'resolved', 'user-id']);
    const items = queueMock.mock.calls.map((c) => c[1]);
    expect(items.find((i) => i.report_id === 7)).toMatchObject({ recipient: 'reporter@example.nz', template: 'reporter_resolved' });
    expect(items.find((i) => i.report_id === 12)).toMatchObject({
      recipient: 'dup@example.nz', template: 'reporter_resolved',
      payload: { ref: 'WL-000012', parent_ref: 'WL-000007' },
    });
  });

  it('recalculates sla_due_at from created_at when severity or location_type changes', async () => {
    const res = await patch({ severity: 'major' });
    expect(res.status).toBe(200);
    const mainUpdate = clientQueries.find((q) => q.text.startsWith('UPDATE reports SET'));
    const slaIndex = mainUpdate?.text.indexOf('sla_due_at');
    expect(slaIndex).toBeGreaterThan(-1);
    expect(mainUpdate?.params).toContainEqual(new Date('2026-01-02T00:00:00Z')); // minor berm 72h → major berm 24h
  });

  it('forbids staff from another council', async () => {
    report.council_id = 2;
    const res = await patch({ status: 'resolved' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('forbidden');
  });
});
