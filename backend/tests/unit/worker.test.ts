import { describe, expect, it, jest } from '@jest/globals';
import { config } from '../../src/config.js';

type Send = (to: string, subject: string, text: string, cc?: string) => Promise<void>;
type Sms = (to: string, text: string) => Promise<void>;

const sendMock = jest.fn<Send>();
const smsMock = jest.fn<Sms>();
const queueMock = jest.fn();
const updates: { text: string; params: unknown[] }[] = [];
let selectText = '';
let sawOutboxSelect = false;
let sawLastOutboxUpdate = false;
let resolveCommitted!: () => void;
const committed = new Promise<void>((resolve) => { resolveCommitted = resolve; });

const payload = {
  ref: 'WL-000007', category: 'road', severity: 'major', zone: 'Citywide',
  sla_due_at: '2026-01-01T12:00:00Z', tracking_url: 'https://example.nz/r/7',
  volunteer_name: 'A Volunteer', unsubscribe_url: 'https://api.example.nz/api/v1/volunteers/unsubscribe?token=u',
  verify_url: 'https://api.example.nz/api/v1/volunteers/verify?token=u',
  parent_ref: 'WL-000001', api_url: 'https://api.example.nz/api/v1/reports/7',
  council: 'Demo Council', lat: -41.28, lng: 174.77, created_at: '2026-01-01T00:00:00Z',
  description: 'water everywhere', authority_note: 'duty@example.nz',
  cc: 'attacker-controlled@example.nz',
};

const emailTemplates = [
  'new_report', 'sla_due_soon', 'sla_breached', 'reporter_receipt', 'reporter_resolved',
  'reporter_private', 'volunteer_new_report', 'volunteer_verify', 'story_graph_export', 'leak_report_copy',
];
const rows = [
  ...emailTemplates.map((template, i) => ({
    id: i + 1, channel: 'email', recipient: `${template}@example.nz`, template, payload, attempts: 0,
  })),
  { id: 11, channel: 'sms', recipient: '3130', template: 'authority_sms', payload, attempts: 0 },
  { id: 12, channel: 'email', recipient: 'retry@example.nz', template: 'new_report', payload, attempts: 0 },
  { id: 13, channel: 'email', recipient: 'fatal@example.nz', template: 'new_report', payload, attempts: 4 },
  { id: 14, channel: 'email', recipient: 'unknown@example.nz', template: 'unknown_template', payload, attempts: 0 },
  { id: 15, channel: 'pigeon', recipient: 'unsupported', template: 'new_report', payload, attempts: 0 },
];

const client = {
  query: jest.fn(async (text: string, params?: unknown[]) => {
    if (text.includes('FROM notification_outbox')) {
      selectText = text;
      sawOutboxSelect = true;
      return { rows };
    }
    if (text.startsWith('UPDATE notification_outbox')) {
      updates.push({ text, params: params ?? [] });
      if ((params ?? []).includes(15)) sawLastOutboxUpdate = true;
      return { rowCount: 1 };
    }
    if (text === 'COMMIT' && sawOutboxSelect && sawLastOutboxUpdate) resolveCommitted();
    return { rows: [], rowCount: 0 };
  }),
  release: jest.fn(),
};

jest.unstable_mockModule('../../src/db.js', () => ({
  pool: { connect: async () => client },
  query: jest.fn(),
  withTx: jest.fn(),
}));
jest.unstable_mockModule('../../src/services/outbox.js', () => ({
  emailConfigured: () => true,
  queue: queueMock,
  send: sendMock,
}));
jest.unstable_mockModule('../../src/services/submission.js', () => ({
  sendSms: smsMock,
  smsBody: (p: { category: string; lat: number; lng: number; tracking_url: string }) =>
    `Water leak, ${p.category}. Lat ${p.lat.toFixed(5)}, long ${p.lng.toFixed(5)}. Photos: ${p.tracking_url}`,
}));

sendMock.mockImplementation(async (to) => {
  if (to === 'retry@example.nz' || to === 'fatal@example.nz') throw new Error('provider down');
});
smsMock.mockResolvedValue(undefined);

const oldSmsUrl = config.smsGateway.url;
config.smsGateway.url = 'https://sms.example/send';
const originalSetInterval = global.setInterval;
global.setInterval = (() => 0) as unknown as typeof setInterval;
await import('../../src/worker.js');
global.setInterval = originalSetInterval;
await committed;
config.smsGateway.url = oldSmsUrl;

describe('worker outbox drain characterization (RR-LD-012, RR-LD-013)', () => {
  const sentByRecipient = new Map(sendMock.mock.calls.map((c) => [c[0], c]));

  it('claims at most 20 rows with FOR UPDATE SKIP LOCKED in one transaction', () => {
    expect(selectText).toContain('LIMIT 20');
    expect(selectText).toContain('FOR UPDATE SKIP LOCKED');
    expect(client.query).toHaveBeenCalledWith('BEGIN');
    expect(client.query).toHaveBeenCalledWith('COMMIT');
  });

  it('renders and sends all eleven supported templates', () => {
    for (const template of emailTemplates) {
      const call = sentByRecipient.get(`${template}@example.nz`);
      expect(call).toBeDefined();
      expect(typeof call?.[1]).toBe('string');
      expect((call?.[2] ?? '').length).toBeGreaterThan(0);
    }
    expect(smsMock).toHaveBeenCalledWith('3130', expect.stringContaining('Water leak, road.'));
  });

  it('never honours payload cc on any outbound email', () => {
    for (const call of sendMock.mock.calls) expect(call[3]).toBeUndefined();
  });

  it('story_graph_export carries exactly one URL: the public API JSON URL', () => {
    const text = sentByRecipient.get('story_graph_export@example.nz')?.[2] ?? '';
    expect(text.match(/https?:\/\/\S+/g)).toEqual(['https://api.example.nz/api/v1/reports/7']);
    expect(text).toContain('public page: example.nz/r/7');
  });

  it('volunteer templates include unsubscribe links', () => {
    for (const template of ['volunteer_new_report', 'volunteer_verify']) {
      expect(sentByRecipient.get(`${template}@example.nz`)?.[2]).toContain(String(payload.unsubscribe_url));
    }
  });

  it('duplicate closure templates mention the parent report ref', () => {
    expect(sentByRecipient.get('reporter_resolved@example.nz')?.[2]).toContain('WL-000001');
    expect(sentByRecipient.get('reporter_private@example.nz')?.[2]).toContain('WL-000001');
  });

  it('permanently fails unknown templates and unsupported channels', () => {
    const failed = updates.filter((u) => u.text.includes("status = 'failed'"));
    expect(failed.some((u) => u.params[0] === 'unknown template unknown_template' && u.params[1] === 14)).toBe(true);
    expect(failed.some((u) => u.params[0] === 'unsupported channel pigeon' && u.params[1] === 15)).toBe(true);
  });

  it('retries send failures with 2^attempts minutes and permanently fails at five attempts', () => {
    const retry = updates.find((u) => u.params[3] === 12 && u.text.includes("interval '1 minute'"));
    expect(retry?.params.slice(0, 3)).toEqual([1, 'provider down', 2]);
    const fatal = updates.find((u) => u.text.includes("status = 'failed'") && u.params[2] === 13);
    expect(fatal?.params.slice(0, 2)).toEqual([5, 'provider down']);
  });
});
