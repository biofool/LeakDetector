import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import request from 'supertest';

let selectRow: Record<string, unknown> | null;
let updateRowCount: number;
const updateQueries: { text: string; params: unknown[] }[] = [];

const queryMock = jest.fn(async (text: string, params?: unknown[]) => {
  if (String(params?.[0]) === 'bad-uuid') {
    const e = new Error('invalid uuid') as Error & { code?: string };
    e.code = '22P02';
    throw e;
  }
  if (text.startsWith('SELECT id, active, verified')) return { rows: selectRow ? [selectRow] : [] };
  if (text.startsWith('UPDATE volunteers')) {
    updateQueries.push({ text, params: params ?? [] });
    return { rowCount: updateRowCount };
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
const token = '00000000-0000-4000-8000-000000000000';

beforeEach(() => {
  selectRow = { id: 1, active: true, verified: false };
  updateRowCount = 1;
  updateQueries.length = 0;
  queryMock.mockClear();
});

describe('volunteer token page characterization (RR-LD-022)', () => {
  it('GET renders bilingual confirmation HTML and never mutates', async () => {
    for (const action of ['verify', 'unsubscribe']) {
      const res = await request(app).get(`/api/v1/volunteers/${action}?token=${token}`);
      expect(res.status).toBe(200);
      expect(res.text).toContain('<form method="post"');
      expect(res.text).toMatch(/Kia|Kua|Click/);
    }
    expect(updateQueries).toHaveLength(0);
  });

  it('POST verify sets verified+active and POST unsubscribe sets active=false', async () => {
    const verify = await request(app).post('/api/v1/volunteers/verify').type('form').send({ token });
    expect(verify.status).toBe(200);
    expect(updateQueries[0].text).toContain('verified = true, active = true');

    const unsub = await request(app).post('/api/v1/volunteers/unsubscribe').type('form').send({ token });
    expect(unsub.status).toBe(200);
    expect(updateQueries[1].text).toContain('active = false');
  });

  it('invalid or unmatched tokens get a 404 page, including bad uuid literals', async () => {
    updateRowCount = 0;
    const badLiteral = await request(app).get('/api/v1/volunteers/verify?token=bad-uuid');
    expect(badLiteral.status).toBe(404);
    const noMatch = await request(app).post('/api/v1/volunteers/verify').type('form').send({ token });
    expect(noMatch.status).toBe(404);
  });
});
