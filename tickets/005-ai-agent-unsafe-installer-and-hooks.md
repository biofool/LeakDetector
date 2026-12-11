# 005 — Unsafe AI-agent instructions: bx curl|sh installer, repo-venv hooks

**Status: Resolved locally** (fixed 2026-11-29) — upstream sync still open
**Severity: medium — validated, real**

## Findings (both validated)

1. `.devin/skills/bx/SKILL.md` instructed agents to install `bx` with
   `curl -fsSL https://raw.githubusercontent.com/brave/brave-search-cli/main/scripts/install.sh | sh`
   — unpinned, moving-target remote code executed with user privileges, and
   phrased as a default instruction to AI agents.
2. `.claude/hooks/post_edit_lint.py` (`_ruff`) executed repo-controlled
   `.venv/bin/ruff`, `backend/.venv/bin/ruff` or `venv/bin/ruff` on every
   edit — a hostile clone/planted venv gets code execution in the user's
   session. The code comment even acknowledged the hole.

## Fixes applied

- `bx/SKILL.md`: both curl|sh references removed. Agents are told NOT to
  self-install and to ask the user for a pinned release binary from the
  GitHub releases page.
- `post_edit_lint.py`: repo-venv ruff execution removed entirely; only the
  ruff on PATH runs, else `py_compile` fallback. `_repo_root` (now unused)
  removed. Compiles clean.

## Owner actions remaining

1. **Upstream sync needed**: `post_edit_lint.py` is vendored from
   `biofool/magic-compact-devin` (canonical copy `src/post_edit_lint.py`).
   Fix it there or the next re-vendor reintroduces the hole. Same for other
   repos with the vendored hook.
2. The `bx` skill ships in other repos / skill sources — check for the same
   curl|sh line wherever the skill is vendored.
3. Report-adjacent, not fixed here: `automated-browser-solutions` skill
   suggests unauthenticated CDP on `0.0.0.0:9222` and rw-mounted `npm ci`
   containers; `.devin/wiki/gotchas.md` / `wiki/Security.md` claim
   SHA-pinning of actions that does not exist (tags only). Both are docs —
   review upstream.
