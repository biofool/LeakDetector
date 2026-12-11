import { describe, expect, it, jest } from '@jest/globals';
import { config } from '../../src/config.js';

const queueMock = jest.fn<(client: unknown, item: Record<string, unknown>) => Promise<void>>();
queueMock.mockResolvedValue(undefined);

const makeClient = (kind: 'outbox' | 'sweep', resolveDone: () => void, state: { done: boolean }) => ({
  query: jest.fn(async (text: string) => {
    if (kind === 'outbox' && text.includes('FROM notification_outbox')) return { rows: [] };
    if (kind === 'sweep' && text.includes('FROM reports')) {
      state.done = true;
      return {
        rows: [
          { id: 7, category: 'road', severity: 'major', sla_due_at: '2026-01-01T12:00:00Z', zone_name: 'Citywide', alert_emails: ['zone@example.nz'], tpl: 'sla_due_soon' },
          { id: 8, category: 'berm', severity: 'minor', sla_due_at: '2026-01-01T00:00:00Z', zone_name: 'Fallback Zone', alert_emails: [], tpl: 'sla_breached' },
        ],
      };
    }
    if (kind === 'sweep' && text === 'COMMIT' && state.done) resolveDone();
    return { rows: [], rowCount: 0 };
  }),
  release: jest.fn(),
});

let resolveDone!: () => void;
const sweepDone = new Promise<void>((resolve) => { resolveDone = resolve; });
const state = { done: false };
const outboxClient = makeClient('outbox', resolveDone, state);
const sweepClient = makeClient('sweep', resolveDone, state);
let connectCount = 0;

jest.unstable_mockModule('../../src/db.js', () => ({
  pool: { connect: async () => (++connectCount === 1 ? outboxClient : sweepClient) },
  query: jest.fn(),
  withTx: jest.fn(),
}));
jest.unstable_mockModule('../../src/services/outbox.js', () => ({
  emailConfigured: () => true,
  queue: queueMock,
  send: jest.fn(),
}));
jest.unstable_mockModule('../../src/services/submission.js', () => ({
  sendSms: jest.fn(),
  smsBody: () => 'sms body',
}));

const oldFallback = config.alertFallbackEmail;
config.alertFallbackEmail = 'fallback@example.nz';
const originalSetInterval = global.setInterval;
global.setInterval = (() => 0) as unknown as typeof setInterval;
await import('../../src/worker.js');
global.setInterval = originalSetInterval;
await sweepDone;
config.alertFallbackEmail = oldFallback;

describe('worker SLA sweep characterization (RR-LD-014)', () => {
  it('queries open non-duplicates in the breached or due-soon window', () => {
    const select = sweepClient.query.mock.calls.map((c) => String(c[0])).find((t) => t.includes('FROM reports')) ?? '';
    expect(select).toContain("r.status IN ('received','investigating','contractor_assigned')");
    expect(select).toContain('r.is_duplicate_of IS NULL');
    expect(select).toContain("LEAST(interval '2 hours', (r.sla_due_at - r.created_at) * 0.25)");
  });

  it('queues template-specific dedupe-keyed email to zone alert addresses or fallback', () => {
    const items = queueMock.mock.calls.map((c) => c[1]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      report_id: 7, channel: 'email', recipient: 'zone@example.nz', template: 'sla_due_soon',
      dedupe_key: 'sla_due_soon:7:zone@example.nz',
    });
    expect(items[1]).toMatchObject({
      report_id: 8, channel: 'email', recipient: 'fallback@example.nz', template: 'sla_breached',
      dedupe_key: 'sla_breached:8:fallback@example.nz',
    });
    expect(items[0].payload).toMatchObject({ ref: 'WL-000007', category: 'road', severity: 'major', zone: 'Citywide' });
  });

  it('commits the sweep transaction', () => {
    expect(sweepClient.query).toHaveBeenCalledWith('BEGIN');
    expect(sweepClient.query).toHaveBeenCalledWith('COMMIT');
    expect(sweepClient.release).toHaveBeenCalled();
  });
});
