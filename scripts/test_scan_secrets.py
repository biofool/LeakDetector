#!/usr/bin/env python3
"""Regression tests for scan_secrets.py — run with pytest or plain python3.

Covers the adversarial-review bypass (2026-11-29, tickets/004): a trailing
comment such as "# example" must not suppress a real key on a KEY=value line.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from scan_secrets import scan_content  # noqa: E402

# Realistic-shape keys that contain no placeholder words themselves.
# Built by concatenation so this fixture file itself does not trip the
# scanner (it scans contiguous source text, not runtime values).
AWS_KEY = "AKIA" + "1234567890ABCDEF"
OR_KEY = "sk-or-v1-" + "abcdefghijklmnopqrstuvwx"


def flagged(content: str) -> list[dict]:
    return scan_content(content, Path("testfile.txt"))


def test_real_key_with_example_comment_is_flagged():
    findings = flagged(f"AWS_ACCESS_KEY_ID={AWS_KEY}  # example\n")
    assert findings, "real key + trailing '# example' comment was suppressed"


def test_real_key_with_fake_comment_is_flagged():
    findings = flagged(f"AWS_ACCESS_KEY_ID={AWS_KEY}  # fake\n")
    assert findings, "real key + trailing '# fake' comment was suppressed"


def test_real_key_with_test_key_comment_is_flagged():
    findings = flagged(f"OPENROUTER_API_KEY={OR_KEY}  # test-key\n")
    assert findings, "real key + trailing '# test-key' comment was suppressed"


def test_plain_real_key_is_flagged():
    assert flagged(f"AWS_ACCESS_KEY_ID={AWS_KEY}\n")


def test_placeholder_value_is_skipped():
    assert not flagged("AWS_ACCESS_KEY_ID=your-key-here\n")
    assert not flagged("AWS_ACCESS_KEY_ID=changeme\n")


def test_placeholder_value_with_comment_is_skipped():
    assert not flagged("AWS_ACCESS_KEY_ID=changeme  # replace before deploy\n")


def test_quoted_placeholder_is_skipped():
    assert not flagged('AWS_ACCESS_KEY_ID="your-key-here"\n')


def test_aws_doc_specimen_key_is_skipped():
    # Canonical AWS docs example key — the word EXAMPLE is inside the match.
    assert not flagged("AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE\n")


def test_base64_png_specimen_is_not_a_facebook_token():
    # Regression: the canonical 1px PNG base64 contains the letters "EAA" inside
    # a longer base64 word; that substring is not a Facebook token.
    png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
    assert not flagged(f"const PNG = '{png_b64}'\n")


def main() -> int:
    tests = [(n, f) for n, f in sorted(globals().items())
             if n.startswith("test_") and callable(f)]
    failed = 0
    for name, fn in tests:
        try:
            fn()
            print(f"PASS {name}")
        except AssertionError as e:
            failed += 1
            print(f"FAIL {name}: {e}")
    print(f"{len(tests) - failed}/{len(tests)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
