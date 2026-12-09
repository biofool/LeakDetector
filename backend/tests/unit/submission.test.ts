import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { config } from '../../src/config.js';
import { alertTargets, sendSms, smsBody } from '../../src/services/submission.js';

const originalFetch = global.fetch;
const fetchMock = jest.fn<typeof fetch>();

afterEach(() => {
  global.fetch = originalFetch;
  fetchMock.mockReset();
  config.smsGateway.url = '';
  config.smsGateway.token = '';
  jest.restoreAllMocks();
});

describe('alertTargets characterization (RR-LD-016 AC1-2)', () => {
  it('uses SMS only when the channel has a number and the gateway is configured', () => {
    config.smsGateway.url = 'https://sms.example/send';
    expect(alertTargets('sms', { sms_number: '3130' }, ['duty@x.nz'], 'fallback@x.nz')).toEqual([
      { channel: 'sms', recipient: '3130' },
    ]);
  });

  it('falls back to email with a warning when SMS has no gateway', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(alertTargets('sms', { sms_number: '3130', email_to: ['intake@x.nz'] }, [], '')).toEqual([
      { channel: 'email', recipient: 'intake@x.nz' },
    ]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('SMS_GATEWAY_URL unset'));
  });

  it('falls back to email with a warning for unimplemented channels', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const channel of ['form_automation', 'vendor_api'] as const) {
      expect(alertTargets(channel, {}, ['duty@x.nz'], '')).toEqual([{ channel: 'email', recipient: 'duty@x.nz' }]);
    }
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('resolves recipients in channel_config, zone, then global-fallback order', () => {
    config.smsGateway.url = '';
    expect(alertTargets('email', { email_to: ['channel@x.nz'] }, ['zone@x.nz'], 'global@x.nz')).toEqual([
      { channel: 'email', recipient: 'channel@x.nz' },
    ]);
    expect(alertTargets('email', {}, ['zone@x.nz'], 'global@x.nz')).toEqual([
      { channel: 'email', recipient: 'zone@x.nz' },
    ]);
    expect(alertTargets('email', {}, [], 'global@x.nz')).toEqual([
      { channel: 'email', recipient: 'global@x.nz' },
    ]);
    expect(alertTargets('email', {}, [], '')).toEqual([]);
  });
});

describe('smsBody characterization (RR-LD-016 AC3)', () => {
  it('is compact and carries fixed-precision coordinates plus the tracking URL', () => {
    const body = smsBody({ category: 'road', lat: -41.28664, lng: 174.77557, tracking_url: 'https://x.nz/r/7' });
    expect(body).toBe('Water leak, road. Lat -41.28664, long 174.77557. Photos: https://x.nz/r/7');
    expect(body.length).toBeLessThanOrEqual(160);
  });
});

describe('sendSms characterization (RR-LD-016 AC3)', () => {
  it('POSTs {to,text} with a bearer token', async () => {
    config.smsGateway.url = 'https://sms.example/send';
    config.smsGateway.token = 'tok';
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    global.fetch = fetchMock;
    await sendSms('3130', 'text');
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('https://sms.example/send');
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(JSON.parse(String(init?.body))).toEqual({ to: '3130', text: 'text' });
  });

  it('throws when the gateway is absent or returns an error', async () => {
    await expect(sendSms('3130', 'text')).rejects.toThrow('SMS_GATEWAY_URL not configured');
    config.smsGateway.url = 'https://sms.example/send';
    fetchMock.mockResolvedValue(new Response('bad', { status: 502 }));
    global.fetch = fetchMock;
    await expect(sendSms('3130', 'text')).rejects.toThrow('sms gateway 502: bad');
  });
});
