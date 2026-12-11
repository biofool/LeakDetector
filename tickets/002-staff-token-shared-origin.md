# 002 — Staff JWT on shared peec.biz origin

**Status: Owner-decision** (local mitigations applied 2026-11-29; durable fix needs hosting/auth architecture decision)
**Severity: medium — validated, domain-sharing is REAL**

## Validation

Domain sharing is confirmed in code/config, not just inference:

- `scripts/deploy.sh` deploys the SPA to `peec.biz/LeakDetector/` — a path on
  the shared PHP host, not a dedicated origin.
- `deploy/peecbiz/api-proxy.php:5` cites `coach-proxy.php` — another app
  (Quantum Aikido coach) is co-hosted on the same `peec.biz` origin.
- localStorage is scoped per-origin, not per-path: any other app on peec.biz
  (or XSS in one) could read `ld_staff_token` — an 8-hour staff bearer token
  for reporter PII, volunteer emails, photo moderation.
- `deploy/peecbiz/htaccess` set no CSP or framing headers (helmet covers only
  API responses, not the SPA/proxy host).

## Mitigations applied locally

- `frontend/src/api/reports.ts`: token moved `localStorage` → `sessionStorage`
  (per-tab; a co-tenant app in another tab can no longer read it; token no
  longer persists on the shared machine beyond the tab).
- `deploy/peecbiz/htaccess`: added CSP (`default-src 'self'`, tile hosts for
  img-src, `frame-ancestors 'none'`, `form-action 'self'`), `X-Frame-Options`,
  `X-Content-Type-Options`, `Referrer-Policy`.
- Regression test: `frontend/src/api/reports.test.ts` — token never touches
  localStorage.

## Owner decisions remaining

1. **Dedicated origin** for the staff UI (e.g. `leaks.aikifield.com` or a
   subdomain of peec.biz) so no co-tenant shares the origin at all. Requires
   DNS/TLS/deploy changes — hosting architecture decision.
2. Alternatively/additionally: move auth to httpOnly cookies or short-lived
   tokens with refresh — auth architecture decision.
3. sessionStorage note: an XSS *inside* the LeakDetector app itself can still
   read the token. No XSS is known today; CSP mitigates injection.
4. Verify the CSP post-deploy (tiles, fonts, service worker) — not yet
   validated against the live site.
