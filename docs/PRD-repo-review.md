# PRD: Repo review (LeakDetector)

**Status:** Active — first run completed 2026-12-09
**Template:** biofool/FindMyStudio `docs/PRD-repo-review.md` (canonical structure; template origin biofool/starter#30)
**Cadence:** monthly, started by the jobs scheduler (never cron). Each run reads the Checkpoint below first and rewrites it last.

## 1. Checkpoint

<!-- RR-CHECKPOINT: P5 rewrites this table at the end of every run. Codes per the legend in section 2. -->
| Field | Value |
|---|---|
| last_run | 2026-12-09 |
| commit | c9573f7a12 (reviewed merged PR #70 head) |
| next_due | 2026-01-09 |
| mode | DELTA |
| tickets | NEW 0 · OK 0 · MRG 0 · DONE 41 · HOLD 2 · STUCK 0 · DROP 0 |
| findings open | S1 0 · S2 1 · S3 4 · K 5 |
| pr | #71 |
| last_ticket_id | RR-LD-043 |

HOLD: RR-LD-039 (deployment — needs Kenneth's yes), RR-LD-043 (operational email go-live / demo-zone retirement — needs Kenneth's yes).

### Run history
| date | commit | mode | DONE | HOLD | STUCK | open S1/S2 | pr |
|---|---|---|---|---|---|---|---|
| 2026-12-09 | c9573f7a12 | FULL | 41 | 2 | 0 | 0/1 | #70 (tests+fixes), #71 (checkpoint) |

### Monthly revisit rule
- `mode DELTA` (default after the first run): P1 extracts only features changed in `git diff <commit>..HEAD`, plus any ticket still `HOLD`, `STUCK` or `K`. New IDs continue from `last_ticket_id`.
- P5 always reviews the whole repo against all tickets, old and new.
- `mode FULL` re-extracts everything. Kenneth asks for it with `RR full`.
- The run appends one row to Run history and rewrites the Checkpoint table in the same PR.

## 2. Process

Run the Manager/Actor/Critic prompts over the whole repo: capture its current feature set as tickets, prove each with tests, fix only real gaps, then review the whole repo. Canonical process text: biofool/FindMyStudio `docs/PRD-repo-review.md` section 2 — the runner rules, prerequisites, RRL legend, handoff files and phase definitions (P1 EXTRACT, P2 PLAN, P3 ACT, P4 MERGE, P5 CRITIC) apply unchanged, with `RR-LD-<NNN>` ticket IDs.

Key rules carried forward:
- Claude subscription only; no GitHub Actions gate, no stored keys, no paid API calls. Repeat runs via the jobs scheduler, never cron.
- State lives in `.agent-work/rr/` (gitignored); copy it back to the main checkout before any worktree removal.
- P3: characterization tests first; code only where an AC is `F` or `N`. Branch `agent/rr-ld-<yyyymmdd>`.
- P4: one PR per run to the default branch (`main`). Never push to `main` directly. Kenneth merges.
- P5: whole-tree review against all tickets; `A` findings go to `COMMENTS.N.md` and re-enter P3→P5, 4-cycle cap, then `STUCK`.

### LeakDetector specifics
- Default branch `main`. Stack: Node/Express backend (`backend/`), React frontend (`frontend/`), PHP host layer (`php/`), Postgres+PostGIS.
- First-run results (2026-12-09): 43 tickets, 110 ACs — 65 P, 45 X, 0 open F/N. Backend evidence: `cd backend && npm run test:unit` (new DB-independent jest harness) 22 suites / 93 tests. Frontend: `cd frontend && npx vitest run` 4 files / 17 tests.
- **Pre-deploy blocker (finding RR-LD.F1, K):** the unit harness proves SQL shape only. The live PostGIS integration/e2e suite MUST run in a docker-capable environment before deploy — SQL-shape mocks cannot prove Postgres RETURNING, duplicate-cascade locking, or FOR UPDATE SKIP LOCKED semantics.
- X surface: PHP hosting behavior, real deployment, browser/e2e flows (Playwright), live email/SMS delivery, route-level rate-limit wiring.
- `HOLD` (needs Kenneth's yes): deployment (`scripts/` deploy paths), operational email go-live, demo-zone retirement, anything that sends real email/SMS, live database migrations.
- Do not touch: secrets/`.env`, production data, the starter layer.
- P1 starting points (next DELTA run): `backend/src/routes/`, `backend/src/services/`, `backend/src/worker.ts`, `backend/src/middleware/`, `frontend/src/`, `php/`.
- Open K findings at this checkpoint: RR-LD.F1..F5 in `.agent-work/rr/COMMENTS.1.md` — all wait on Kenneth's environment (docker-capable host, real PHP host, staging email).

### Never
Deploy, paid API calls, secrets or `.env`, GitHub Actions, push to the default branch, live email/SMS sends, anything on the "needs Kenneth's yes" list.
