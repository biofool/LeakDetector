# Design decisions — where the spec departs from the brief

Each entry compares [`brief.md`](brief.md) with [`spec.md`](spec.md). The
`[D-xx]` tags in `spec.md` point here.

**Types**
- **Change** — the spec does something different from what the brief says.
- **Addition** — the brief did not ask for it; the spec adds it.
- **Assumption** — the brief left it open; the spec picks a default that someone must confirm.

**How to add a decision:** give it the next number, fill in all four fields,
and tag the matching line in `spec.md` with `[D-xx]`. Do not renumber old
entries. If a decision is reversed, mark it **Superseded by D-yy** and leave
the text.

| ID | Type | Summary | Status |
|---|---|---|---|
| [D-01](#d-01) | Change | `computeSLA` takes `severity`, not `category` | Accepted |
| [D-02](#d-02) | Change | `category` and `location_type` share one enum; reporter cannot set `location_type` | Accepted |
| [D-03](#d-03) | Addition | `councils` table | Accepted |
| [D-04](#d-04) | Addition | `notification_outbox` table + `worker` service | Accepted |
| [D-05](#d-05) | Addition | `POST /auth/login` (JWT) for staff | Accepted |
| [D-06](#d-06) | Addition | `POST /reports/:id/confirm` + `confirmation_count` | Accepted |
| [D-07](#d-07) | Addition | Extra columns: `gps_accuracy_m`, `public_note`, `resolved_at`, `report_photos.is_hidden` | Accepted |
| [D-08](#d-08) | Assumption | SLA hours are placeholders mapped to DIA urgent / non-urgent | **Needs council confirmation** |
| [D-09](#d-09) | Assumption | Store `geometry(Point,4326)`, query as `geography` | Accepted |
| [D-10](#d-10) | Assumption | Only staff set `is_duplicate_of`; no chains; resolution cascades | Accepted |
| [D-11](#d-11) | Assumption | Reports outside every zone are rejected (`422`), not stored | **Needs product-owner confirmation** |
| [D-12](#d-12) | Addition | Reporter name/contact visible only to owning council's staff | Accepted |
| [D-13](#d-13) | Assumption | Nearby search: recent resolved included, no category filter, radius widened by GPS accuracy | Accepted |
| [D-14](#d-14) | Assumption | `bigint` ids shown as `WL-000123` | Accepted |
| [D-15](#d-15) | Addition | Data-residency check (Railway has no NZ region) | **Needs council confirmation** |
| [D-16](#d-16) | Assumption | Chatham Islands out of scope for v1 | Accepted |
| [D-17](#d-17) | Assumption | Photos optional (0–3), re-encoded, EXIF stripped | Accepted |
| [D-18](#d-18) | Change (brief addendum) | Monorepo `/backend` + `/frontend`, Tailwind, built by Windsurf SWE‑2 | Accepted |

---

<a id="d-01"></a>
## D-01 — `computeSLA` takes `severity`, not `category` (Change)

- **Brief said:** `computeSLA(category, location_type, created_at) → sla_due_at`.
- **Spec does:** `computeSLA(severity, location_type, created_at)`.
- **Why:** The same brief says "SLA based on severity (major/minor) and location type". `category` and `location_type` hold the same values (see D-02), so passing both gives no severity input at all. We read the signature as a typo.
- **Code impact:** `src/sla.js`. Any caller passes `severity` first.

<a id="d-02"></a>
## D-02 — `category` and `location_type` share one enum (Change)

- **Brief said:** Two fields, `category` (enum) and `location_type`, with the **same six values**. Both appear in the `POST /reports` body.
- **Spec does:** One Postgres enum `leak_location` used by both columns.
  - `category` = what the reporter picked. Never edited. Keeps the original report honest.
  - `location_type` = copied from `category` on create. Staff correct it after inspection (e.g. reporter said "berm", crew found it under the road).
  - SLA uses `location_type`.
  - `POST /reports` does **not** accept `location_type`.
- **Why:** Asking the reporter the same question twice adds friction and invites mismatched answers. Keeping both columns still meets the brief's field list and gives staff a correction path without losing the original.
- **Code impact:** Migration enum; `POST` validator ignores/rejects `location_type`; `PATCH` accepts it.

<a id="d-03"></a>
## D-03 — `councils` table (Addition)

- **Brief said:** Tables `reports`, `report_photos`, `council_zones`, `users`.
- **Spec does:** Adds `councils`. `council_zones.council_id` and `users.council_id` reference it.
- **Why:** One council has many zones. Staff need to see every report for their council, not one zone. Without a council row, staff scoping would need a text code repeated across tables.
- **Code impact:** Migration; auth middleware scopes queries by `users.council_id`.

<a id="d-04"></a>
## D-04 — Notification outbox + worker service (Addition)

- **Brief said:** "Councils receive email/SMS alerts." No mechanism given.
- **Spec does:** API inserts rows into `notification_outbox` in the **same transaction** as the report change. A separate `worker` service sends them, retries 5× with backoff, then marks `failed` and logs at ERROR. The worker also runs the SLA sweep every 5 min.
- **Why:**
  - If the API sent email directly and the provider was down, the alert would be lost or the request would fail. The outbox makes alerts durable.
  - Repo rule: *never fail silently* — failed sends stay visible in the table.
  - `dedupe_key` stops the SLA sweep sending the same breach alert every 5 min.
  - Uses Postgres only; no Redis or queue product to run on Railway.
- **Update (#24):** Email-only. The Twilio/SMS path was removed on operator
  direction — the `new_report` email to `zone.alert_emails` CCs the reporter
  when `reporter_contact` is an email (Postmark `Cc`, carried in
  `payload.cc`). Reporter templates queue only for email contacts;
  phone-only contacts get no notification. `alert_sms` / the `sms` channel
  value remain in the schema as legacy, pending a drop migration.
- **Update (#25):** Zones with an empty `alert_emails` (all imported TA
  boundaries until councils supply duty addresses) send authority alerts to
  `ALERT_FALLBACK_EMAIL` when set; unset → no authority alert for the zone.
- **Code impact:** Migration; `src/worker.js`; extra Railway service.

<a id="d-05"></a>
## D-05 — `POST /auth/login` (Addition)

- **Brief said:** `PATCH` is "council staff only". No login endpoint listed.
- **Spec does:** Email + password login returning an 8 h JWT. Passwords hashed with argon2id or bcrypt.
- **Why:** "Staff only" needs a way to identify staff and their council. JWT keeps the API stateless.
- **Code impact:** Auth route, middleware, rate limit 10 per 15 min.

<a id="d-06"></a>
## D-06 — "I've seen it too" confirm endpoint (Addition)

- **Brief said:** Show nearby reports before submission. No action defined for "yes, that's the same leak".
- **Spec does:** `POST /reports/:id/confirm` adds 1 to `reports.confirmation_count`. The reporter flow ends there.
- **Why:** Without it, the reporter's only choice is to submit a duplicate anyway. The count is also a useful signal of impact for staff.
- **Code impact:** One endpoint, one column, rate limit 10 per hour per IP; `409` on resolved reports.

<a id="d-07"></a>
## D-07 — Extra columns (Addition)

| Column | Why |
|---|---|
| `reports.gps_accuracy_m` | Widens the duplicate search when GPS is poor (D-13); helps crews judge the pin. |
| `reports.public_note` | Lets staff tell the public "crew booked Thursday" without exposing internal notes. |
| `reports.resolved_at` | Needed to measure resolution time against `sla_due_at` (`met` / `missed`). `updated_at` is not safe — any later edit moves it. |
| `report_photos.is_hidden` | Staff can hide photos showing faces, number plates or private property (Privacy Act 2020). |

<a id="d-08"></a>
## D-08 — SLA hours are placeholders (Assumption — needs council confirmation)

- **Brief said:** "e.g., major road/meter leaks ≤12 hours, minor footpath/berm ≤3 days, etc."
- **Spec does:** A full 2 × 6 table (see `spec.md` §4). Major road/meter = 12 h and minor footpath/berm = 72 h, as in the brief. The other cells are our defaults.
  - Maps **major → urgent**, **minor → non-urgent**, matching the DIA *Non-Financial Performance Measures Rules 2013* that councils already report against.
  - Treats the hours as **resolution** targets, in calendar time, 24/7.
- **Why:** The brief gave examples, not a full table. Each council sets its own targets in its Long-Term Plan.
- **Action needed:** Get the real targets from each partner council. If they differ per council, add a per-council override (e.g. `councils.sla_overrides jsonb`) and record a new decision.

<a id="d-09"></a>
## D-09 — `geometry(Point,4326)` stored, `geography` for distance (Assumption)

- **Brief said:** "geom (PostGIS)", PostGIS index on geom, ST_DWithin within 30 m.
- **Spec does:** Store `geometry(Point,4326)` with a normal GIST index (for map bounding boxes) **and** an expression index on `(geom::geography)` (for metre distances).
- **Why:** `ST_DWithin` on plain 4326 geometry measures in **degrees**, not metres — a classic bug. Casting to geography gives metres. Keeping storage as geometry keeps zone polygons and map queries simple.
- **Alternative considered:** Store in NZTM2000 (EPSG:2193, metres). Rejected for v1: every input and output needs `ST_Transform`, and NZTM does not cover the Chatham Islands.
- **Code impact:** Distance queries must use exactly `geom::geography` or the index is not used.

<a id="d-10"></a>
## D-10 — Duplicate marking rules (Assumption)

- **Brief said:** `is_duplicate_of` nullable FK, set via `PATCH` by staff.
- **Spec does:**
  - The server never sets `is_duplicate_of` by itself. It only suggests (`possible_duplicates`, `nearby_open_count`).
  - No chains: the target must not itself be a duplicate.
  - The target must be in the same council.
  - When the parent is resolved or closed, the worker gives its duplicates the same status.
  - Duplicates are excluded from SLA statistics.
- **Why:** Two leaks 20 m apart can be real, separate faults. A person decides. No chains keeps queries one level deep.

<a id="d-11"></a>
## D-11 — Reject reports outside every council zone (Assumption — needs product-owner confirmation)

- **Brief said:** Council zone assignment by point-in-polygon. Behaviour when no zone matches: not stated.
- **Spec does:** `422 outside_service_area`. The PWA tells the reporter to contact their council directly. `council_zone_id` is `NOT NULL`.
- **Why:** An unassigned report alerts nobody and has no SLA owner. Telling the reporter now is more honest than storing a report no one will act on.
- **Alternative:** Accept with `council_zone_id = NULL` and alert a platform admin. Choose this if the project wants coverage data from non-partner areas.

<a id="d-12"></a>
## D-12 — Reporter personal information is private (Addition)

- **Brief said:** Fields `reporter_name`, `reporter_contact`. Visibility not stated.
- **Spec does:** Never returned on public responses. Returned only to staff of the council that owns the report.
- **Why:** Privacy Act 2020. The public map and nearby search are open to anyone.

<a id="d-13"></a>
## D-13 — Nearby-search behaviour (Assumption)

- **Brief said:** Find reports within ~30 m with `ST_DWithin`.
- **Spec does:**
  - Default 30 m; client may ask 10–200 m.
  - Effective radius = `max(radius_m, min(accuracy_m, 100))` — phone GPS is often worse than 30 m.
  - Includes reports resolved in the last 7 days ("is it leaking again?").
  - Does **not** filter by category — the same leak is often reported as berm by one person and footpath by another.
  - Excludes reports already marked as duplicates.

<a id="d-14"></a>
## D-14 — `bigint` ids shown as `WL-000123` (Assumption)

- **Brief said:** `id`. Type not stated.
- **Spec does:** `bigint GENERATED ALWAYS AS IDENTITY`. UI and messages show `WL-` + zero-padded id.
- **Why:** Short enough to read out over the phone or fit in an SMS. Reports are public, so guessable ids expose nothing private (D-12 protects the private fields).

<a id="d-15"></a>
## D-15 — Data residency (Addition — needs council confirmation)

- **Brief said:** Deploy on Railway.
- **Spec does:** Keeps Railway, but flags that Railway has no NZ region. Reporter contact details would be stored offshore.
- **Why:** Privacy Act 2020, IPP 12 (cross-border disclosure). Some councils have data-residency policies.
- **Action needed:** Confirm with each partner council before go-live.

<a id="d-16"></a>
## D-16 — Chatham Islands out of scope for v1 (Assumption)

- **Spec does:** Accepts lng 166…179 only. The Chathams sit near lng −176.5 (across the antimeridian), which needs special bounding-box handling.
- **Revisit:** If Chatham Islands Council joins.

<a id="d-17"></a>
## D-17 — Photo handling (Assumption)

- **Brief said:** "GPS + photo + category"; `photos[]` in the request.
- **Spec does:**
  - 0–3 photos, **optional**. The PWA strongly prompts for one.
  - Server re-encodes to webp (1600 px + 400 px thumbnail) with `sharp` and strips all EXIF.
  - Stored in an S3-compatible bucket, not on the server disk.
- **Why:**
  - Optional: some reporters cannot take a photo (night, no camera permission). A report without a photo beats no report.
  - EXIF strip: phone photos carry the GPS position, device and time; some are taken from the reporter's own property.
  - Bucket: Railway service disks are wiped on redeploy unless a volume is attached.

<a id="d-18"></a>
## D-18 — Monorepo `/backend` + `/frontend`, built by Windsurf SWE‑2 (Change — from the brief addendum)

- **Brief said (addendum):** Windsurf SWE‑2 implements the spec in a monorepo with `/backend` (Node/Express + PostGIS) and `/frontend` (React + Vite + Tailwind). Keep the spec implementation-ready for Windsurf.
- **Spec v0.1 had:** `apps/api` and `apps/web`, no CSS framework named.
- **Spec does now:**
  - `/backend` holds the API **and** the worker. They are one npm package with two start commands (`npm start`, `npm run worker`) and two Railway services.
  - `/frontend` is React + Vite + Tailwind + `vite-plugin-pwa`. Public reporting, public map and staff dashboard stay in this one app.
  - New `spec.md` §6: implementer rules, file tree, libraries, env vars, scripts, and a milestone list (M1–M11) with an acceptance check for each.
  - Choices we made inside the addendum:
    - **Backend in JavaScript (CommonJS)** — matches the §4 code and keeps the stack small for a junior.
    - **Frontend in TypeScript** — Vite's React template default; typed API client catches field-name mistakes.
    - `docker-compose.yml` at the root for local PostGIS + MinIO.
- **Why:** An AI implementer works best with explicit file paths, a fixed library list, small tasks, and a test for "done". Rule 1 in §6.1 ("do not invent") stops it filling gaps with guesses.
- **Open:** What happens to the current FastAPI MVP in `app/` and `static/` — see [`spec-vs-mvp.md`](spec-vs-mvp.md#open-decisions).

<a id="d-19"></a>
## D-19 — Council contact registry: channel model (Addition — #34)

- **Issue #34 found:** most NZ councils publish no dedicated leak mailbox; intake is phone-first (24/7 line), an online service-request form, or the Antenno app. Email is usually the general council inbox.
- **Schema does:** `councils` gains `entity` (servicing body — e.g. Tiaki Wai vs the council itself), `contact_phone`, `contact_form_url`, `contact_app`. `council_zones.alert_emails` stays the email send target.
- **Data:** `backend/data/council-contacts.json` keyed by Stats NZ TA name, applied by `scripts/import-contacts.ts` (`npm run contacts`). The importer validates alert email syntax and requires absolute http(s) form URLs before any database write. Verified contacts cover 11 TAs; all others keep empty `alert_emails` → `ALERT_FALLBACK_EMAIL`.
- **API/UI:** report responses carry `council_zone.contact {entity, phone, form_url, app}`; the public tracking/status pages show a bilingual "urgent? contact the council" card only when channels exist.
- **Open:** the Tiaki Wai direct mailbox is unconfirmed — the registry uses the legacy `customer@wellingtonwater.co.nz` until Tiaki Wai publishes its own. Snap Send Solve is the incumbent third-party app; no integration planned.

<a id="d-20"></a>
## D-20 — Council submission channels (#35)

- **Issue #35 found:** no universal submission API exists for NZ councils — only Auckland publishes a dedicated faults mailbox; Watercare also takes free-text SMS at 3130. Form automation needs council consent; vendor APIs (Datascape/Authority/TechOne) need partnerships.
- **Spec does:** `councils.submission_channel` picks one intake adapter per council: `email` (Postmark — universal baseline), `sms` (generic HTTPS `SMS_GATEWAY_URL` — POST `{to, text}`), `form_automation`/`vendor_api` reserved and fall back to email with a WARN. `channel_config` JSONB holds `{sms_number, email_to, form_url, field_map, api_creds_ref}`.
- **Reporter-side SMS:** the tracking page shows a `sms:` deep link for SMS-channel councils — the reporter's own phone sends the text, so it's free and needs no gateway. Body carries category, lat/lng and the public `/r/:id` photo link.
- **Photos:** SMS can't carry images; the public tracking URL is the photo link. Cloudflare R2 + Image Resizing is the intended host (S3-compatible `S3_*` config already covers it); optimization only applies when delivery passes through the CF edge on a proxied zone.

<a id="d-21"></a>
## D-21 — Volunteer "power users" (#37)

- **Issue #37 asks:** let community members register as volunteers — `hands_on` (help with the fix) or `routing` (help the report reach the right place).
- **Schema does:** `volunteers` table — name, email, `council_zone_id`, `help_types volunteer_help[]`, optional note, `consent_staff_only` flag, `active`, `unsubscribe_token` (uuid). One row per `(lower(email), council_zone_id)`; a repeat signup upserts and re-activates.
- **API:** `POST /api/v1/volunteers` (public, rate-limited 10/h per IP; zone by `council_zone_id` or `lat`+`lng`), `GET /api/v1/volunteers/unsubscribe?token=` (public, bilingual HTML confirmation), `GET /api/v1/volunteers` (staff JWT; council staff scoped to their council, `platform_admin` sees all + can filter), `GET /api/v1/councils` (public id/name-only zone picker — no emails).
- **Notifications:** report create queues one `volunteer_new_report` email per active zone volunteer via the existing outbox/Postmark path — capped at 20 volunteers per report, dedupe-keyed per report+volunteer. Every email carries the unsubscribe link (`API_PUBLIC_URL`-rooted). Email only — no outbound SMS.
- **Privacy:** volunteer contact details are staff-only. Signup returns the same generic response whether the email is new or already registered; no public endpoint returns volunteer PII. The volunteer email payload is built field by field (no reporter `cc`), and the worker only honours `payload.cc` on the `new_report` authority alert — before #44 the reporter was CC'd on every volunteer email.
- **Out of scope (per issue):** volunteer accounts/login, ratings, scheduling, auto-assignment — staff-mediated for MVP.

<a id="d-22"></a>
## D-22 — Email provider: Cloudflare Email Service (Addition — #38)

- **Issue #26 was blocked on a Postmark token.** Operator direction: use Cloudflare instead.
- **Spec does:** the outbox worker picks a provider at send time — Cloudflare Email Service REST (`POST /accounts/{CF_ACCOUNT_ID}/email/sending/send`, bearer `CF_API_TOKEN`, `CF_EMAIL_FROM`) when `CF_API_TOKEN` is set, else Postmark, else rows stay pending (same defer behaviour). `cc` is supported on both paths (reporter CC on the authority alert).
- **Sending domain (revised 2026-10-10):** `leaks@aikifield.com`. The original plan was `peec.biz`, but peec.biz is a *partial* (CNAME) Cloudflare zone — authoritative DNS is GreenGeeks (`ns1/ns2.greengeeks.net`) — and Email Sending requires Cloudflare DNS: the Onboard Domain wizard rejects it with "This zone doesn't use Cloudflare as its authoritative nameserver". `aikifield.com` is a full zone already onboarded and Configured for Email Sending (SPF `include:_spf.mx.cloudflare.net`, DKIM `cf-bounce._domainkey`, DMARC `p=none`), so it needs no DNS work. Replies to `leaks@aikifield.com` reach the operator via the aikifield.com Email Routing catch-all. Moving peec.biz to full Cloudflare DNS would allow a peec.biz sender later.
- **Operator steps:** create an account API token with **Email Sending: Edit** (#39), then set `CF_ACCOUNT_ID`/`CF_API_TOKEN`/`CF_EMAIL_FROM` in `/opt/leakdetector/leakdetector.env` and *recreate* the api + worker containers (`docker restart` does not re-read `--env-file`) — see #42. The account is on Workers Paid (verified 2026-10-10), which Email Sending to arbitrary recipients requires.

<a id="d-23"></a>
## D-23 — story_graph export over email (Addition — #43)

- **Issue #43 asks:** feed each new report into story_graph (biofool/story_graph#123 is the receive side).
- **Spec does:** the report-create transaction queues one `story_graph_export` email to `STORY_GRAPH_INGEST_EMAIL` (empty → disabled; prod `story_graph@aikifield.com` since 2026-10-26 — see address split below), `dedupe_key: story_graph:{id}`. Delivery uses the normal outbox provider (Cloudflare Email Sending, else Postmark, else rows stay pending).
- **Receive path (revised 2026-10-26, biofool/story_graph#234):** `story_graph@aikifield.com` → `story-graph-email` worker → `STORY_URLS` KV → story_graph `scripts/ingest_from_kv.py`, which ingests the public `GET /api/v1/reports/{id}` JSON. `corpus@aikifield.com` now belongs to AIR — the original R2 path below is superseded.
- **Receive path (superseded):** AIRichardMoon `corpus-email-ingest` worker → R2 `corpus-inbox` → story_graph `scripts/ingest_from_r2.py` (daily).
- **Privacy:** the payload is built field by field — `ref`, `tracking_url`, `api_url`, `category`, `severity`, `zone`, `created_at` — never spread from the authority-alert payload, so reporter name/contact (`cc`) and coordinates are never sent. Nothing leaves that the public `/r/{id}` page doesn't already show.
- **Body format:** `api_url` (public `GET /api/v1/reports/{id}` JSON) on the first line, then `key: value` lines. The receiving worker extracts *every* URL in the subject and body, so the API URL must stay the only one — the tracking page is written scheme-less (`peec.biz/LeakDetector/r/{id}`) so a human can find it without the ingest treating it as a second URL.
- **URL decision (resolved 2026-10-10):** carry the public JSON API URL, not the tracking page. `/r/{id}` is a client-rendered SPA — without JavaScript it serves only the `<title>`, and story_graph's `fetch_page` does not run JavaScript. The API JSON gives the extractor real report fields. `tracking_url` stays in the outbox payload for the record but is never rendered as a fetchable URL.
- **Receive-side bugs fixed in story_graph:** `fetch_page` advertised `Accept-Encoding: br` with no brotli decoder, so Cloudflare-compressed responses (including peec.biz) arrived as still-compressed bytes — fixed by dropping `br` from the header. Processed-object deletion scoped to leak exports — biofool/story_graph#134.
- **Caveat:** `64_ingest_from_r2.py` deletes processed R2 objects. Fine for leak reports (graph-only), but the bucket is shared with the AIRichardMoon corpus — see biofool/story_graph#134 for the cleanup scoping.


<a id="d-24"></a>
## D-24 — No-JS public report pages

- **Problem:** the SPA serves only a shell without JavaScript — the public tracking page `/r/{id}` and report view `/reports/{id}` rendered nothing for crawlers, no-JS browsers, and story_graph's fetcher (see D-23).
- **Spec does:** `deploy/peecbiz/report.php` is a self-contained PHP page on the same host. `.htaccess` routes `^r/{id}` and `^reports/{id}` to it before the SPA fallback. It fetches `GET /api/v1/reports/{id}` from the same upstream as `api-proxy.php` (`$leak_api_origin` + optional `leak-proxy.local.php`) and renders the full report — ref, status, location + OSM link, description, SLA/verified/confirmation badges, public note, photos, council contact channels, status history, and the resolved banner.
- **Confirm without JS:** the "I've seen it too" button is a plain `<form method="post">`; `report.php` forwards `POST /api/v1/reports/{id}/confirm` server-side and PRG-redirects back with `?confirmed=ok|duplicate|error`.
- **Kept:** the SPA route stays for in-app navigation (JS users); `report.php` uses no JavaScript at all. `index.html` gains a `<noscript>` notice pointing at the tracking pages.
- **story_graph export (D-23):** unchanged — the export email still carries the API JSON URL (richer for extraction), though `/r/{id}` would now also be ingestable.

<a id="d-25"></a>
## D-25 — Basemap: LINZ Basemaps (#29)

- **Problem:** the map used OpenStreetMap's public tile servers, whose usage policy forbids production/heavy traffic.
- **Spec does:** `LeafletMap` uses LINZ Basemaps XYZ (`https://basemaps.linz.govt.nz/v1/tiles/{tileset}/3857/{z}/{x}/{y}.webp?api={key}`) when `VITE_LINZ_BASEMAPS_KEY` is set at build time. The tileset defaults to `aerial` (`VITE_LINZ_BASEMAPS_TILESET`), and the attribution string comes from the LINZ docs. Without a key it falls back to OSM with a console WARN, for dev only. `scripts/deploy.sh` passes the key through from the caller's env and warns when it is unset.
- **Key type:** LINZ issues per-browser "individual" keys "for individual users"; public apps need a free, site-restricted **Developer** key requested from `basemaps@linz.govt.nz` (verified on basemaps.linz.govt.nz and the LINZ Get-started guide, 2026-10-10). The key ships in tile URLs (site-restricted), but stays out of the repo.
- **Open:** `aerial` has no street labels. If reporters need them, evaluate the vector `topographic` style (needs MapLibre GL, not Leaflet raster) once the key exists.

<a id="d-26"></a>
## D-26 — Security-hardening batch (#48–#56)

Adversarial review findings, all fixed in one pass:

- **#48 client IP for rate limits.** `trust proxy` removed entirely — the origin is publicly reachable, so client-supplied `X-Forwarded-For` is attacker-controlled. Rate limits key on `middleware/clientIp.ts`: the peec.biz PHP proxies (`api-proxy.php`, `report.php`) send `X-LD-Proxy-Secret` + `X-LD-Client-Ip`; only a matching `PROXY_SHARED_SECRET` honours the asserted IP. Unset/mismatched → socket address, which a remote client cannot spoof. `remote-setup.sh` generates the secret into `leakdetector.env` on first install; `deploy.sh` writes `leak-proxy.local.php` on peec.biz from the deploy caller's env (rsync `--delete` would wipe a hand-placed file).
- **#49 JWT_SECRET.** `config.ts` throws at startup when `NODE_ENV=production` and `JWT_SECRET` is unset — no public default is ever used to sign staff tokens.
- **#50 unsubscribe.** `GET /volunteers/unsubscribe` renders a bilingual confirm page and never mutates (mail scanners prefetch links); the form POST performs the update.
- **#51 volunteer verification.** `volunteers.verified` (migration 008; existing rows grandfathered). Signup queues a `volunteer_verify` email (dedupe: one per volunteer per day); report fan-out requires `active AND verified`. Re-signup never re-activates an unsubscribed or unverified row — the verify POST is the only way back in. Verify is also GET-confirm → POST, so scanners can't auto-verify.
- **#52 hidden photos.** `PATCH …/photos/:id {is_hidden:true}` moves both objects to fresh keys (`services/photos.ts rotateStoredKey`), so the already-shared `/uploads` URL 404s. Staff still see the photo at the new key; unhide re-lists it publicly.
- **#53 deactivated staff.** `optionalStaff` re-reads the user row per request — deactivated/deleted accounts get 401 immediately, and role/council changes apply without re-login.
- **#54 photo pipeline.** `processPhoto` runs before the DB transaction (keys are `reports/{uuid}.webp`); stored objects are deleted best-effort if the report insert fails.
- **#55 CSRF.** `originCheck` middleware on all public mutating endpoints (report create, confirm, volunteer signup/verify/unsubscribe): browser `Origin` must match `PUBLIC_BASE_URL`/`API_PUBLIC_URL`/`CORS_ORIGIN`; absent `Origin` (proxy/curl) stays allowed.
- **#56 report.php hrefs.** Council `form_url` passes an http/https scheme allowlist; `sms_number` is digit-sanitised like `phone`.

<a id="d-27"></a>
## D-27 — Ops copy of every report to leakreports@aikifield.com

- **Ask:** every new report also goes to `leakreports@aikifield.com` (ops inbox,
  Cloudflare-forwards to kenneth@magicsolutions.biz) so a human can route it to
  the correct authority.
- **Spec does:** report-create queues one `leak_report_copy` email when
  `LEAK_REPORTS_EMAIL` is set (empty → disabled), `dedupe_key:
  leak_report_copy:{id}`.
- **Routing note:** `authority_note` is built from the same `alertTargets()`
  result the real authority alert used — the note can never drift from actual
  delivery. Empty targets → "check the council website".
- **Privacy:** field-by-field payload like the story_graph export — includes
  description and coordinates (the authority needs them) but never reporter
  name/contact.
- **Receive path (Cloudflare Email Routing):** `leakreports@aikifield.com` →
  forward `kenneth@magicsolutions.biz` — requires destination verification;
  until then the zone catch-all sends it to `kronsensei@gmail.com`.

<a id="d-28"></a>
## D-28 — Firecrawl council-contact enrichment pilot (#72)

- **Boundary:** `backend/scripts/firecrawl-council-enrichment.ts` is read-only research tooling. It writes review candidates to audit JSON only — never the database, never `backend/data/council-contacts.json`, and never outbound mail.
- **Council universe:** Stats NZ TA 2026 names from `backend/data/zones/ta-2026-clipped.geojson` define the councils to research. Rows absent from the contact registry count as missing `form_url`, `phone`, and `emails`; partially populated registry rows count only their missing fields.
- **Cost control:** live runs fail fast without `FIRECRAWL_API_KEY`. Before billable calls they declare CloudManagement intent using Firecrawl credit accounting (2 credits per search, 1 credit per scraped page) and the conservative budget conversion `FIRECRAWL_BUDGET_USD_PER_CREDIT` (default 0.005, budget control rather than invoice cost). Final actual calls/credits are reported back. `--dry-run` prints exact queries and worst-case credits without network or key.
- **Evidence model:** each field query selects the first official-looking council/water-entity result, scrapes only that page, and records source URL, retrieval time, evidence lines, confidence, and an official-page heuristic. Fixture tests cover extraction and reporting; tests make no network calls.
- **Alexandria:** not used — the available government index is US-focused and no NZ council/local-government/water provider was found. Ordinary Firecrawl search plus targeted scrape remains the pilot path.

<a id="d-29"></a>
## D-29 — Boundary gaps: coverage simplification + nearest-zone fallback (#79)

- **Problem:** per-polygon `ST_SimplifyPreserveTopology` made neighbouring TA borders diverge, leaving thin holes where report intake returned 422.
- **Spec does:** boundary files are simplified as a polygon coverage with shapely/GEOS `coverage_simplify`; `import-zones.ts` imports GeoJSON exactly by default and per-polygon simplification is opt-in. `scripts/check-zone-coverage.py` measures union holes and overlapping pairs during refresh.
- **Runtime guarantee:** when no zone covers a point, `zoneForPoint()` chooses the nearest zone whose boundary is within 100 m (geography distance). Outside 100 m the report is still rejected as outside the service area.
- **PostGIS rejected for the refresh:** `ST_CoverageSimplify` needs GEOS 3.12+. The Debian `postgis/postgis:16-3.4` local image and `postgis/postgis:16-3.5` deploy image are built against GEOS 3.9, even though they expose PostGIS 3.4/3.5. shapely 2.2 wheels use a new enough GEOS and need no production dependency.
