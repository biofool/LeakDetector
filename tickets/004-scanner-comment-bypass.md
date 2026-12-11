# 004 — scan_secrets.py placeholder suppression hides real keys

**Status: Resolved locally** (fixed 2026-11-29) — upstream sync still open
**Severity: medium — validated, real**

## Finding

`scripts/scan_secrets.py` (`scan_content`, ~lines 114-117): on a `KEY=value`
line, the placeholder check ran against everything after `=` **including
trailing comments**. A real key with a short comment was skipped:

```
AWS_ACCESS_KEY_ID=AKIA<16 random chars>  # example   → suppressed (len < 40, contains "example")
OPENROUTER_API_KEY=sk-or-v1-<20+ chars>  # fake      → suppressed
```

Validated: yes — value_part included the comment, length cap 40 fits a
20-char key plus a short comment.

## Fix applied

- Trailing comments (`\s+#…`) are stripped from the value part before the
  placeholder check; surrounding quotes are stripped as syntax.
- Pure placeholders still skip (`your-key-here`, `changeme`, even with
  comments); the AWS docs specimen `AKIAIOSFODNN7EXAMPLE` still skips
  (placeholder word inside the match itself).
- Regression tests: `scripts/test_scan_secrets.py` — 8/8 pass, runnable with
  plain `python3` or pytest.

## Residual / owner actions

1. **Upstream sync needed**: `scan_secrets.py` is vendored from
   `biofool/starter` (canonical source). Apply the same fix there and in
   other consumer repos, or drift-check will overwrite this fix.
2. Known residual limitation: the match-level placeholder check still drops a
   real random key whose body happens to contain `xxx`/`fake` etc.
   (low probability, not attacker-controlled). Tightening this risks false
   positives in docs — left as-is deliberately.
3. The report's note that the pattern set misses repo-specific secret types
   (Cloudflare tokens, Postmark, JWT_SECRET, PROXY_SHARED_SECRET,
   SMS_GATEWAY_TOKEN) is valid but not fixed — consider adding generic
   high-entropy assignment patterns upstream.
