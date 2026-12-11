# 001 — Arbitrary CC on council alert emails

**Status: Resolved** (fixed locally, 2026-11-29)
**Severity: medium — validated, real**

## Finding

`POST /api/v1/reports` is unauthenticated. An email-shaped `reporter_contact`
was copied into `payload.cc` (`backend/src/routes/reports_create.ts`) and the
worker sent every `new_report` authority email with `Cc: <that address>`
(`backend/src/worker.ts`). Impact:

- The CC'd party sees the `To:` header — exposes private council duty
  mailboxes (which `routes/councils.ts` promises are never exposed).
- The service could be used to send unsolicited mail to arbitrary addresses
  from the `leaks@aikifield.com` sender domain — abuse vector, sender
  reputation damage.
- Rate limit (5/hour per IP) is the only barrier; IP rotation bypasses it.

## Fix applied

- `reports_create.ts`: `cc` removed from the outbox payload. Reporter gets
  the separate `reporter_receipt` email only (To-only).
- `worker.ts`: payload `cc` is never honoured for any template —
  defense-in-depth even if a future caller writes `cc` into a payload.
- Regression test added: `backend/tests/reports.test.ts` — "never carries the
  unverified reporter contact as cc on any outbox mail".

## Residual

If CC-ing the reporter is a product requirement, it needs double-opt-in email
verification first (verify link per report). Not implemented — no product
requirement stated.
