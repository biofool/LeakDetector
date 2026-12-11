import { describe, expect, it, jest } from '@jest/globals';
import request from 'supertest';

const queryMock = jest.fn(async () => ({
  rows: [
    { council_id: 1, council_name: 'B Council', zone_id: 2, zone_name: 'North' },
    { council_id: 1, council_name: 'B Council', zone_id: 3, zone_name: 'South' },
    { council_id: 2, council_name: 'A Council', zone_id: 4, zone_name: 'Only' },
  ],
}));

jest.unstable_mockModule('../../src/db.js', () => ({
  query: queryMock,
  pool: {},
  withTx: jest.fn(),
}));

const { createApp } = await import('../../src/app.js');

describe('public councils directory characterization (RR-LD-024 AC1)', () => {
  it('groups zones under councils and exposes only id/name fields', async () => {
    const res = await request(createApp()).get('/api/v1/councils');
    expect(res.status).toBe(200);
    expect(res.body.results).toEqual([
      { id: 1, name: 'B Council', zones: [{ id: 2, name: 'North' }, { id: 3, name: 'South' }] },
      { id: 2, name: 'A Council', zones: [{ id: 4, name: 'Only' }] },
    ]);
    expect(JSON.stringify(res.body)).not.toMatch(/phone|form_url|alert_emails|contact/);
  });
});
