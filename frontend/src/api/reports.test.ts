// frontend/src/api/reports.test.ts — api client request shapes (fetch stubbed).
import { describe, expect, it, vi, beforeEach, type MockInstance } from 'vitest';
import { nearby, patchReport, createReport, listReports, session } from './reports.js';

const ok = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

let fetchMock: MockInstance;

beforeEach(() => {
  vi.restoreAllMocks();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

describe('api client', () => {
  it('nearby() builds the spec query', async () => {
    fetchMock.mockResolvedValue(ok({ radius_m: 30, results: [] }));
    await nearby(-41.29, 174.78, 30, 12);
    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).toContain('/api/v1/reports/nearby?');
    expect(url).toContain('lat=-41.29');
    expect(url).toContain('lng=174.78');
    expect(url).toContain('radius_m=30');
    expect(url).toContain('accuracy_m=12');
  });

  it('patchReport() sends Bearer token + JSON body', async () => {
    fetchMock.mockResolvedValue(ok({ id: 1 }));
    await patchReport(1, { status: 'investigating', verified: true }, 'tok123');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/api/v1/reports/1');
    expect(init.method).toBe('PATCH');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok123');
    expect(JSON.parse(init.body as string)).toEqual({ status: 'investigating', verified: true });
  });

  it('createReport() posts FormData without a JSON content-type', async () => {
    fetchMock.mockResolvedValue(ok({ id: 7, ref: 'WL-000007' }));
    const fd = new FormData();
    fd.set('category', 'berm');
    const r = await createReport(fd);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe('POST');
    expect(init.body).toBe(fd);
    expect((init.headers as Record<string, string>)['Content-Type']).toBeUndefined();
    expect(r.ref).toBe('WL-000007');
  });

  it('listReports() serialises filters', async () => {
    fetchMock.mockResolvedValue(ok({ page: 1, limit: 50, total: 0, results: [] }));
    await listReports({ status: 'received,investigating', council_zone_id: 3, sla: 'breached' });
    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).toContain('status=received%2Cinvestigating');
    expect(url).toContain('council_zone_id=3');
    expect(url).toContain('sla=breached');
  });

  it('throws ApiError with the spec error shape', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 'outside_service_area', message: 'no zone' } }), { status: 422 }),
    );
    await expect(listReports({})).rejects.toMatchObject({ status: 422, code: 'outside_service_area' });
  });
});

describe('staff session storage (tickets/002)', () => {
  it('keeps the staff token in sessionStorage, never localStorage', () => {
    const ss = new Map<string, string>();
    const ls = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => ss.get(k) ?? null,
      setItem: (k: string, v: string) => ss.set(k, v),
      removeItem: (k: string) => ss.delete(k),
    });
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => ls.get(k) ?? null,
      setItem: (k: string, v: string) => ls.set(k, v),
      removeItem: (k: string) => ls.delete(k),
    });
    session.set({ token: 'tok123', user: { id: 'u', display_name: 'd', role: 'staff', council_id: 1 } });
    expect(ls.size).toBe(0);
    expect(ss.size).toBe(1);
    expect(session.get()?.token).toBe('tok123');
    session.clear();
    expect(session.get()).toBeNull();
  });
});

describe('remaining typed endpoint wrappers (RR-LD-038 AC1)', () => {
  beforeEach(() => {
    fetchMock.mockResolvedValue(ok({}));
  });

  it('calls public report, confirm, councils, and volunteer-list endpoints', async () => {
    const { getReport, confirmReport, listCouncils, listVolunteers } = await import('./reports.js');
    await getReport(7);
    await confirmReport(7);
    await listCouncils();
    await listVolunteers('tok123');
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls[0]).toContain('/api/v1/reports/7');
    expect(urls[1]).toContain('/api/v1/reports/7/confirm');
    expect(urls[2]).toContain('/api/v1/councils');
    expect(urls[3]).toContain('/api/v1/volunteers');
    expect((fetchMock.mock.calls[3][1]?.headers as Record<string, string>).Authorization).toBe('Bearer tok123');
  });

  it('calls photo moderation, login, and volunteer signup with JSON bodies', async () => {
    const { patchPhotoHidden, login, signupVolunteer } = await import('./reports.js');
    await patchPhotoHidden(7, 3, true, 'tok123');
    await login('staff@example.nz', 'secret');
    await signupVolunteer({ name: 'A', email: 'a@example.nz', council_zone_id: 1, help_types: ['routing'], consent: true });

    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/v1/reports/7/photos/3');
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ is_hidden: true });
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({ email: 'staff@example.nz', password: 'secret' });
    expect(String(fetchMock.mock.calls[2][0])).toContain('/api/v1/volunteers');
    expect(JSON.parse(String(fetchMock.mock.calls[2][1]?.body)).consent).toBe(true);
  });
});
