import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { config } from '../../src/config.js';

let userRows: Record<string, unknown>[] = [];
const queryMock = jest.fn(async () => ({ rows: userRows }));

jest.unstable_mockModule('../../src/db.js', () => ({
  query: queryMock,
  pool: {},
  withTx: jest.fn(),
}));

const { createApp } = await import('../../src/app.js');
const app = createApp();

beforeAll(async () => {
  userRows = [{
    id: '00000000-0000-4000-8000-000000000000',
    email: 'staff@example.nz',
    password_hash: await argon2.hash('correct-password'),
    display_name: 'Staff Person',
    role: 'council_admin',
    council_id: 3,
  }];
});

describe('staff login characterization (RR-LD-008)', () => {
  it('returns an eight-hour JWT and user object for correct credentials', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({ email: 'staff@example.nz', password: 'correct-password' });
    expect(res.status).toBe(200);
    expect(res.body.user).toEqual({
      id: '00000000-0000-4000-8000-000000000000', display_name: 'Staff Person', role: 'council_admin', council_id: 3,
    });
    const decoded = jwt.verify(res.body.token, config.jwtSecret) as jwt.JwtPayload;
    expect(decoded.sub).toBe(res.body.user.id);
    expect(decoded.role).toBe('council_admin');
    expect(decoded.council_id).toBe(3);
    expect((decoded.exp ?? 0) - (decoded.iat ?? 0)).toBe(8 * 3600);
  });

  it('returns the same 401 bad_credentials envelope for wrong password and unknown email', async () => {
    const wrong = await request(app).post('/api/v1/auth/login').send({ email: 'staff@example.nz', password: 'wrong' });
    userRows = [];
    const unknown = await request(app).post('/api/v1/auth/login').send({ email: 'nobody@example.nz', password: 'wrong' });
    for (const res of [wrong, unknown]) {
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('bad_credentials');
      expect(res.body.error.message).toBe('invalid email or password');
    }
  });
});
