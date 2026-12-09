import { describe, expect, it, jest } from '@jest/globals';
import { config } from '../../src/config.js';

const sendMock = jest.fn();
const smsMock = jest.fn();
const updates: { text: string; params: unknown[] }[] = [];
let sawOutboxSelect = false;
let sawLastOutboxUpdate = false;
let resolveCommitted!: () => void;
const committed = new Promise<void>((resolve) => { resolveCommitted = resolve; });

const rows = [
  { id: 1, channel: 'email', recipient: 'duty@example.nz', template: 'new_report', payload: {}, attempts: 0 },
  { id: 2, channel: 'sms', recipient: '3130', template: 'authority_sms', payload: {}, attempts: 0 },
];

const client = {
  query: jest.fn(async (text: string, params?: unknown[]) => {
    if (text.includes('FROM notification_outbox')) {
      sawOutboxSelect = true;
      return { rows };
    }
    if (text.startsWith('UPDATE notification_outbox')) {
      updates.push({ text, params: params ?? [] });
      if ((params ?? []).includes(2)) sawLastOutboxUpdate = true;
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
  emailConfigured: () => false,
  queue: jest.fn(),
  send: sendMock,
}));
jest.unstable_mockModule('../../src/services/submission.js', () => ({
  sendSms: smsMock,
  smsBody: () => 'sms body',
}));

const oldSmsUrl = config.smsGateway.url;
config.smsGateway.url = '';
const originalSetInterval = global.setInterval;
global.setInterval = (() => 0) as unknown as typeof setInterval;
await import('../../src/worker.js');
global.setInterval = originalSetInterval;
await committed;
config.smsGateway.url = oldSmsUrl;

describe('worker missing-provider deferral characterization (RR-LD-012 AC2)', () => {
  it('defers email and SMS rows for ten minutes without burning attempts or sending', () => {
    expect(sendMock).not.toHaveBeenCalled();
    expect(smsMock).not.toHaveBeenCalled();
    const deferred = updates.filter((u) => u.text.includes("interval '10 minutes'"));
    expect(deferred.map((u) => u.params[0])).toEqual([1, 2]);
    expect(deferred.every((u) => !u.text.includes('attempts'))).toBe(true);
  });
});
