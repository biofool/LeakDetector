# 006 — Remaining adversarial-review findings (not prioritized, validated)

**Status: Open**
Rollup of report findings outside the five priority items. Validated against
current code unless marked otherwise; not fixed in this pass.

## Simple / low-effort candidates

1. `volunteers_signup.ts:79-87` — re-signup overwrites name/help_types/note on
   an already-verified volunteer without email ownership proof; attacker
   `name` interpolates into verify email (phishing-text vector). Fix: update
   only unverified rows, strip URLs from name.
2. `api-proxy.php` does not forward `Origin` — `originCheck` bypassed for all
   requests through peec.biz. Fix: forward HTTP_ORIGIN or reject foreign
   origins in the proxy.
3. `deploy/remote-setup.sh:71-72` — API published on `0.0.0.0:8002`; bind
   `127.0.0.1:8002:8080` behind host nginx.
4. `config.ts:33-47` — JWT secret falls back to `dev-insecure-secret` unless
   NODE_ENV=production. Fix: refuse to start when unset outside
   test/development.
5. `rateLimit.ts:16` — any non-empty DISABLE_RATE_LIMIT (even `0`/`false`)
   disables all limits. Fix: compare to `'1'`, refuse in production.
6. `clientIp.ts:15` — proxy secret compared with `===`; use
   `crypto.timingSafeEqual`.
7. `reports_public.ts:302-318` — public GET by id returns `closed_private`
   reports with exact lat/lng; ids enumerable. Apply list visibility rule.
8. `scripts/deploy.sh`, `psql-remote.sh`, `scripts/fix/*.sh` —
   `StrictHostKeyChecking=no` on prod SSH. Pin known_hosts.
9. sharp `limitInputPixels` default (~268 MP) — decompression-bomb surface on
   a 1-OCPU VM. Set `limitInputPixels: 40e6`.
10. `docker-compose.yml` — dev Postgres/MinIO on `0.0.0.0`, default creds,
    anonymous bucket download. Bind `127.0.0.1`.
11. `scripts/jev_review.py` — imports repo-local `config.secrets` (code
    execution if planted), reads multiple `.env*` files, uses another
    product's GCP project; diff text can steer the classifier. Not installed
    as a hook today.

## Supply chain / deployment hygiene

12. Actions tag-pinned not SHA-pinned; `pip-audit` installed unpinned in
    `dependency-audit.yml`; docker images `minio/minio:latest`, `minio/mc:latest`
    unpinned; `node:22-slim` and `postgis` by tag only.
13. `qs 6.16.0` moderate GHSA-6pq8-jhm2-2vcw — `npm update qs` (assessed
    unreachable via express `qs.parse` in the report).
14. `.devin/wiki/gotchas.md` / `wiki/Security.md` falsely claim SHA-pinning —
    correct or implement.

## False-positive notes from validation

- "alert emails are never exposed" claim in councils.ts holds for the API
  surface; the CC leak was the real exposure path (now fixed, tickets/001).
- No critical/high vulns found by the reviewer in authn/authz, SQL, XSS —
  spot-checks concur (parameterized queries, argon2id, council scoping).
