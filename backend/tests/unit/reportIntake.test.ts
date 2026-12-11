import { afterEach, describe, expect, it, jest } from '@jest/globals';
import request from 'supertest';
import { config } from '../../src/config.js';

const queueMock = jest.fn<(client: unknown, item: Record<string, unknown>) => Promise<void>>();
queueMock.mockResolvedValue(undefined);
const insertParams: unknown[][] = [];
let volunteerRows: Record<string, unknown>[] = [];

const reportRow = {
  id: 7,
  created_at: '2026-01-01T00:00:00Z',
};

const client = {
  query: jest.fn(async (text: string, params?: unknown[]) => {
    if (text.startsWith('INSERT INTO reports')) {
      insertParams.push(params ?? []);
      return { rows: [reportRow] };
    }
    if (text.includes('FROM volunteers')) return { rows: volunteerRows };
    return { rows: [], rowCount: 1 };
  }),
};

const zone = {
  id: 3, name: 'Citywide', council_id: 1, council_name: 'Demo Council',
  alert_emails: ['duty@example.nz'], entity: 'Demo Water', contact_phone: '0800',
  contact_form_url: 'https://council.example/form', contact_app: 'Antenno',
  submission_channel: 'email', channel_config: {},
};

jest.unstable_mockModule('../../src/db.js', () => ({
  pool: {},
  query: jest.fn(),
  withTx: async (fn: (c: unknown) => Promise<unknown>) => fn(client),
}));
jest.unstable_mockModule('../../src/services/zones.js', () => ({
  zoneForPoint: async () => zone,
}));
jest.unstable_mockModule('../../src/services/duplicates.js', () => ({
  findNearby: async () => [],
  effectiveRadius: (r = 30) => r,
}));
jest.unstable_mockModule('../../src/services/outbox.js', () => ({
  queue: queueMock,
  send: jest.fn(),
  emailConfigured: () => false,
}));

const { createApp } = await import('../../src/app.js');
const app = createApp();

afterEach(() => {
  queueMock.mockClear();
  insertParams.length = 0;
  volunteerRows = [];
  config.storyGraphIngestEmail = '';
  config.leakReportsEmail = '';
});

const postValid = (contact = '021 234 5678') => request(app).post('/api/v1/reports')
  .field('category', 'berm').field('severity', 'minor')
  .field('lat', '-41.29').field('lng', '174.78')
  .field('description', 'water bubbling')
  .field('reporter_name', 'A Reporter')
  .field('reporter_contact', contact);

describe('report intake fan-out characterization (RR-LD-001 AC3/AC5, RR-LD-003)', () => {
  it('normalises a NZ mobile and returns the spec creation payload', async () => {
    const res = await postValid();
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      id: 7,
      ref: 'WL-000007',
      status: 'received',
      tracking_url: 'http://127.0.0.1:5173/r/7',
      possible_duplicates: [],
    });
    expect(res.body.council_zone).toMatchObject({ id: 3, name: 'Citywide', council: 'Demo Council' });
    expect(res.body.council_zone.contact).toMatchObject({ phone: '0800', form_url: 'https://council.example/form' });
    expect(insertParams[0][7]).toBe('+64212345678');
  });

  it('queues authority alert and reporter receipt separately, with no reporter cc path', async () => {
    const res = await postValid();
    expect(res.status).toBe(201);
    const items = queueMock.mock.calls.map((c) => c[1]);
    const authority = items.find((i) => i.template === 'new_report');
    const receipt = items.find((i) => i.template === 'reporter_receipt');
    expect(authority).toMatchObject({ channel: 'email', recipient: 'duty@example.nz', report_id: 7 });
    expect(receipt).toBeUndefined(); // phone-only reporters get no receipt

    queueMock.mockClear();
    const emailRes = await postValid('reporter@example.nz');
    expect(emailRes.status).toBe(201);
    const emailItems = queueMock.mock.calls.map((c) => c[1]);
    expect(emailItems.find((i) => i.template === 'reporter_receipt')).toMatchObject({
      channel: 'email', recipient: 'reporter@example.nz', report_id: 7,
    });
    expect(JSON.stringify(items)).not.toContain('attacker-controlled');
    expect(items.every((i) => !('cc' in (i.payload as Record<string, unknown>)))).toBe(true);
  });

  it('queues volunteer, story-graph, and ops-copy mail field-by-field without reporter contact', async () => {
    volunteerRows = [{ id: 9, name: 'Vol Unteer', email: 'vol@example.nz', unsubscribe_token: '00000000-0000-4000-8000-000000000000' }];
    config.storyGraphIngestEmail = 'story@example.nz';
    config.leakReportsEmail = 'ops@example.nz';
    const res = await postValid();
    expect(res.status).toBe(201);
    const items = queueMock.mock.calls.map((c) => c[1]);
    for (const template of ['volunteer_new_report', 'story_graph_export', 'leak_report_copy']) {
      expect(items.some((i) => i.template === template)).toBe(true);
    }
    const volunteer = items.find((i) => i.template === 'volunteer_new_report');
    expect(volunteer?.recipient).toBe('vol@example.nz');
    expect(volunteer?.dedupe_key).toBe('volunteer_new_report:7:9');
    const story = items.find((i) => i.template === 'story_graph_export');
    expect(story?.payload).not.toHaveProperty('lat');
    expect(story?.payload).not.toHaveProperty('lng');
    expect(JSON.stringify(items)).not.toContain('+64212345678');
    expect(JSON.stringify(items)).not.toContain('A Reporter');
  });
});
