# 003 — secret-scan.yml closed `if` with `done`, CI scan never ran

**Status: Resolved** (fixed 2026-11-29)
**Severity: medium — validated, real**

## Finding

`.github/workflows/secret-scan.yml` had a shell syntax error: the
`if [ -f scripts/scan_secrets.py ]` block was closed with `done` instead of
`fi`. The workflow step failed with a syntax error on every run — the
repo's CI secret scan never actually ran (or failed noiselessly). Validated
against current file before fixing.

## Fix applied

- `done` → `fi` in `.github/workflows/secret-scan.yml`.
- Verified: YAML parses, extracted run block passes `bash -n`.
- Verified the scanner itself passes clean on the current tree:
  `python3 scripts/scan_secrets.py --dry-run` → 0 findings, exit 0.

## Residual

- Consider a workflow-lint check (actionlint) in CI to catch broken workflow
  shells at PR time. Not implemented.
