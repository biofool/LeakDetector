import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../../src/config.js';
import { ApiError } from '../../src/middleware/errors.js';

const queryMock = jest.fn<(text: string, params?: unknown[]) => Promise<{ rows: unknown[] }>>();

jest.unstable_mockModule('../../src/db.js', () => ({
  query: queryMock,
  pool: {},
  withTx: jest.fn(),
}));

const { optionalStaff, requireStaff } = await import('../../src/middleware/staffAuth.js');

const reqWith = (authorization?: string) => ({
  headers: authorization ? { authorization } : {},
}) as unknown as Request;
const res = {} as Response;
const nextSpy = () => jest.fn() as unknown as NextFunction & jest.Mock;

beforeEach(() => queryMock.mockReset());

describe('staff auth middleware characterization (RR-LD-011 AC1-2)', () => {
  it('optionalStaff passes through without a token', async () => {
    const req = reqWith();
    const next = nextSpy();
    optionalStaff(req, res, next);
    expect(next).toHaveBeenCalledWith();
    expect((req as Request).user).toBeUndefined();
    expect(queryMock).not.toHaveBeenCalled();
  });

  it('optionalStaff rejects a present-but-invalid token instead of downgrading to public', async () => {
    const next = nextSpy();
    optionalStaff(reqWith('Bearer not-a-token'), res, next);
    await new Promise((resolve) => setImmediate(resolve));
    const err = next.mock.calls[0]?.[0] as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(401);
    expect(err.code).toBe('invalid_token');
    expect(queryMock).not.toHaveBeenCalled();
  });

  it('re-reads the user row and rejects deactivated or deleted accounts', async () => {
    queryMock.mockResolvedValue({ rows: [] });
    const token = jwt.sign({}, config.jwtSecret, { subject: 'user-id' });
    const next = nextSpy();
    optionalStaff(reqWith(`Bearer ${token}`), res, next);
    await new Promise((resolve) => setImmediate(resolve));
    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining('FROM users'), ['user-id']);
    const err = next.mock.calls[0]?.[0] as ApiError;
    expect(err.status).toBe(401);
    expect(err.message).toContain('deactivated or no longer exists');
  });

  it('uses fresh role/council/display-name values from the database row', async () => {
    queryMock.mockResolvedValue({ rows: [{ role: 'council_staff', council_id: 8, display_name: 'Fresh Name' }] });
    const token = jwt.sign({ role: 'platform_admin', council_id: null, name: 'Stale Name' }, config.jwtSecret, { subject: 'user-id' });
    const req = reqWith(`Bearer ${token}`);
    const next = nextSpy();
    optionalStaff(req, res, next);
    await new Promise((resolve) => setImmediate(resolve));
    expect(next).toHaveBeenCalledWith();
    expect(req.user).toEqual({ id: 'user-id', role: 'council_staff', council_id: 8, display_name: 'Fresh Name' });
  });

  it('requireStaff returns 401 unauthenticated when no token is present', () => {
    const next = nextSpy();
    requireStaff(reqWith(), res, next);
    const err = next.mock.calls[0]?.[0] as ApiError;
    expect(err.status).toBe(401);
    expect(err.code).toBe('unauthenticated');
  });
});
