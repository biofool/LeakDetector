# 007 — Canonical security propagation

**Status: Resolved locally** (2026-11-29) — owner push/deploy remains
**Severity: high**

## Changes

- `scripts/jev_review.py` replaced with canonical starter `2026.11.29b`: fixed OpenRouter Decisions endpoint, no redirects, and exactly one explicit environment key. Removed `.env` reading, cross-project secret lookup, broad key discovery, and configurable endpoint behavior. This resolves the local part of ticket 006 item 11.
- `scripts/scan_secrets.py` replaced with canonical starter `2026.11.29`: trailing comments no longer suppress real secrets.
- Existing hook and bx skill were verified and left unchanged: the hook uses PATH-only ruff, and the bx skill does not instruct agents to run a remote installer.

## Verification

- `python3 -m py_compile scripts/jev_review.py scripts/scan_secrets.py` — pass.
- `python3 scripts/jev_review.py --selftest` — pass.
- `git diff --check` — pass.
- `timeout 30 python3 scripts/scan_secrets.py --dry-run` — pass; 277 files scanned, 0 secrets found.
- `scan_content` regression: real key with `# example` comment flagged; documented placeholder skipped — pass.

## Owner actions remaining

Review, push, and deploy through the normal LeakDetector process. Keep ticket 006 open for its unrelated remaining findings.
