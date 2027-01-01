import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const queryMock = jest.fn<(text: string, params?: unknown[]) => Promise<{ rows: unknown[] }>>();

jest.unstable_mockModule('../../src/db.js', () => ({
  query: queryMock,
  pool: {},
  withTx: jest.fn(),
}));

const { zoneForPoint } = await import('../../src/services/zones.js');

beforeEach(() => queryMock.mockReset());

describe('zoneForPoint characterization (RR-LD-018)', () => {
  it('queries the smallest covering zone, then the nearest zone inside 100 m', async () => {
    queryMock.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] });
    await expect(zoneForPoint(174.78, -41.29)).resolves.toBeNull();
    const [sql, params] = queryMock.mock.calls[0];
    expect(sql).toContain('ST_Covers(z.boundary');
    expect(sql).toContain('ORDER BY ST_Area(z.boundary) ASC');
    expect(sql).toContain('LIMIT 1');
    expect(params).toEqual([174.78, -41.29]);
    const [fallbackSql, fallbackParams] = queryMock.mock.calls[1];
    expect(fallbackSql).toContain('ST_DWithin(z.boundary::geography');
    expect(fallbackSql).toContain('100');
    expect(fallbackSql).toContain('ST_Distance(z.boundary::geography');
    expect(fallbackParams).toEqual([174.78, -41.29]);
  });

  it('does not run the nearest-zone fallback when a zone covers the point', async () => {
    queryMock.mockResolvedValueOnce({ rows: [{ id: 1 }] });
    await expect(zoneForPoint(174.78, -41.29)).resolves.toEqual({ id: 1 });
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it('selects council contact fields and submission channel config into the zone record', async () => {
    const row = { id: 3, name: 'Citywide', council_id: 1, council_name: 'Demo', alert_emails: [], entity: 'Water', contact_phone: '0800', contact_form_url: null, contact_app: null, submission_channel: 'sms', channel_config: { sms_number: '3130' } };
    queryMock.mockResolvedValueOnce({ rows: [row] });
    await expect(zoneForPoint(174.78, -41.29)).resolves.toBe(row);
    const [sql] = queryMock.mock.calls[0];
    for (const col of ['c.entity', 'c.contact_phone', 'c.contact_form_url', 'c.contact_app', 'c.submission_channel', 'c.channel_config']) {
      expect(sql).toContain(col);
    }
  });
});
