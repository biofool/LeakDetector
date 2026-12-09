import { describe, expect, it, jest, afterEach } from '@jest/globals';
import type { NextFunction, Request, Response } from 'express';
import { MulterError } from 'multer';
import { z } from 'zod';
import { clientIp } from '../../src/middleware/clientIp.js';
import { rateLimit } from '../../src/middleware/rateLimit.js';
import { originCheck } from '../../src/middleware/originCheck.js';
import { ApiError, errorHandler } from '../../src/middleware/errors.js';
import { canAccess } from '../../src/middleware/staffAuth.js';
import { config } from '../../src/config.js';
import type { StaffUser } from '../../src/types.js';

const reqWith = (parts: Record<string, unknown>) => parts as unknown as Request;
const nextSpy = () => jest.fn() as unknown as NextFunction & jest.Mock;

function resCapture() {
  const out: { status?: number; body?: unknown } = {};
  const res = {
    status(code: number) { out.status = code; return this; },
    json(body: unknown) { out.body = body; return this; },
  } as unknown as Response;
  return { res, out };
}

afterEach(() => {
  jest.restoreAllMocks();
  delete process.env.DISABLE_RATE_LIMIT;
});

describe('clientIp characterization (RR-LD-019 AC1)', () => {
  it('never trusts X-Forwarded-For and falls back to the socket address', () => {
    const req = reqWith({
      headers: { 'x-forwarded-for': '203.0.113.9' },
      socket: { remoteAddress: '198.51.100.7' },
    });
    expect(clientIp(req)).toBe('198.51.100.7');
  });

  it('trusts X-LD-Client-IP only with the matching proxy secret and an IP-shaped value', () => {
    const old = config.proxySecret;
    config.proxySecret = 'unit-secret';
    try {
      const base = { socket: { remoteAddress: '198.51.100.7' } };
      expect(clientIp(reqWith({ ...base, headers: {
        'x-ld-proxy-secret': 'unit-secret', 'x-ld-client-ip': '203.0.113.10',
      } }))).toBe('203.0.113.10');
      expect(clientIp(reqWith({ ...base, headers: {
        'x-ld-proxy-secret': 'wrong', 'x-ld-client-ip': '203.0.113.10',
      } }))).toBe('198.51.100.7');
      expect(clientIp(reqWith({ ...base, headers: {
        'x-ld-proxy-secret': 'unit-secret', 'x-ld-client-ip': 'not an ip!',
      } }))).toBe('198.51.100.7');
    } finally {
      config.proxySecret = old;
    }
  });
});

describe('rateLimit characterization (RR-LD-019 AC2)', () => {
  it('allows requests up to the fixed-window limit then returns the 429 envelope', () => {
    const limiter = rateLimit('unit-fixed', 2, 60_000);
    const req = reqWith({ headers: {}, socket: { remoteAddress: '192.0.2.1' } });
    const n1 = nextSpy();
    const n2 = nextSpy();
    const n3 = nextSpy();
    limiter(req, resCapture().res, n1);
    limiter(req, resCapture().res, n2);
    const third = resCapture();
    limiter(req, third.res, n3);
    expect(n1).toHaveBeenCalledTimes(1);
    expect(n2).toHaveBeenCalledTimes(1);
    expect(n3).not.toHaveBeenCalled();
    expect(third.out.status).toBe(429);
    expect(third.out.body).toEqual({ error: { code: 'rate_limited', message: 'too many requests, try again later' } });
  });

  it('starts a fresh window after expiry', () => {
    const limiter = rateLimit('unit-expiry', 1, 1_000);
    const req = reqWith({ headers: {}, socket: { remoteAddress: '192.0.2.2' } });
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    limiter(req, resCapture().res, nextSpy());
    const blocked = resCapture();
    limiter(req, blocked.res, nextSpy());
    expect(blocked.out.status).toBe(429);
    now.mockReturnValue(1_001_001);
    const n = nextSpy();
    limiter(req, resCapture().res, n);
    expect(n).toHaveBeenCalledTimes(1);
  });

  it('DISABLE_RATE_LIMIT bypasses the limiter', () => {
    process.env.DISABLE_RATE_LIMIT = '1';
    const limiter = rateLimit('unit-disabled', 1, 60_000);
    const req = reqWith({ headers: {}, socket: { remoteAddress: '192.0.2.3' } });
    for (let i = 0; i < 3; i += 1) {
      const n = nextSpy();
      limiter(req, resCapture().res, n);
      expect(n).toHaveBeenCalledTimes(1);
    }
  });
});

describe('originCheck characterization (RR-LD-020 AC1)', () => {
  const run = (origin?: string) => {
    const n = nextSpy();
    originCheck(reqWith({ headers: origin === undefined ? {} : { origin } }), resCapture().res, n);
    return n;
  };

  it('allows absent Origin and configured origins', () => {
    expect(run()).toHaveBeenCalledWith();
    expect(run('http://127.0.0.1:5173')).toHaveBeenCalledWith();
  });

  it('rejects null and unconfigured origins with 403 bad_origin', () => {
    for (const origin of ['null', 'https://evil.example']) {
      const n = run(origin);
      const err = n.mock.calls[0]?.[0] as ApiError;
      expect(err).toBeInstanceOf(ApiError);
      expect(err.status).toBe(403);
      expect(err.code).toBe('bad_origin');
    }
  });
});

describe('errorHandler characterization (RR-LD-020 AC2)', () => {
  it('maps ApiError to the uniform envelope with details', () => {
    const { res, out } = resCapture();
    errorHandler(new ApiError(422, 'outside_service_area', 'no zone', { x: 1 }), reqWith({}), res, nextSpy());
    expect(out.status).toBe(422);
    expect(out.body).toEqual({ error: { code: 'outside_service_area', message: 'no zone', details: { x: 1 } } });
  });

  it('maps zod issues with per-field details', () => {
    let err: unknown;
    try { z.object({ lat: z.number() }).parse({ lat: 'x' }); } catch (e) { err = e; }
    const { res, out } = resCapture();
    errorHandler(err, reqWith({}), res, nextSpy());
    expect(out.status).toBe(400);
    expect((out.body as never as { error: { code: string; details: { field: string }[] } }).error.code).toBe('validation_failed');
    expect((out.body as never as { error: { details: { field: string }[] } }).error.details[0].field).toBe('lat');
  });

  it('maps multer LIMIT_FILE_SIZE to 413 photo_too_large and unknown errors to logged 500s', () => {
    const one = resCapture();
    errorHandler(new MulterError('LIMIT_FILE_SIZE'), reqWith({}), one.res, nextSpy());
    expect(one.out.status).toBe(413);
    expect((one.out.body as never as { error: { code: string } }).error.code).toBe('photo_too_large');

    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const two = resCapture();
    errorHandler(new Error('boom'), reqWith({}), two.res, nextSpy());
    expect(two.out.status).toBe(500);
    expect(two.out.body).toEqual({ error: { code: 'internal', message: 'internal error' } });
    expect(log).toHaveBeenCalled();
  });
});

describe('canAccess characterization (RR-LD-011 AC3)', () => {
  const user = (role: StaffUser['role'], council_id: number | null): StaffUser => ({ id: 'u', role, council_id, display_name: 'd' });
  it('lets platform_admin access every council and scopes other roles to their own', () => {
    expect(canAccess(user('platform_admin', null), 1)).toBe(true);
    expect(canAccess(user('council_admin', 2), 2)).toBe(true);
    expect(canAccess(user('council_admin', 2), 3)).toBe(false);
    expect(canAccess(user('council_staff', 2), 3)).toBe(false);
  });
});
