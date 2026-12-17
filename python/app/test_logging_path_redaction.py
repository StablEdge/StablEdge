from __future__ import annotations

import pytest

from app.llm.proxy.errors import structured_error_payload
from app.logging_redaction import LOG_DIGEST_HEX_CHARS, LOG_DIGEST_PREFIX, REDACTED_PATH, log_digest, redact_paths


@pytest.mark.parametrize(
    ("text", "secret"),
    [
        (r"open C:\Users\alice\report.mp4 failed", "alice"),
        (r"open \\fileserver\share\team\clip.mov failed", "fileserver"),
        (r"verbatim \\?\D:\work\clip.mp4 failed", "work"),
        (r"C:\Users\张三\视频\演示.mp4 不存在", "张三"),
        ("/Users/alice/项目/发布会/演示.mp4 不存在", "alice"),
        ("/home/bob/out/a.wav missing", "bob"),
    ],
)
def test_redact_paths_hides_local_paths(text: str, secret: str) -> None:
    out = redact_paths(text)

    assert REDACTED_PATH in out
    assert secret not in out


@pytest.mark.parametrize(
    "text",
    [
        "plain text without any path",
        "ratio a/b and 1/2 stay",
        r'{"text": "line1\\nline2\\tend"}',
        r"escaped \\n\\t sequences",
        "AGENT_OUTPUT_VALIDATION_FAILED: source 不在允许枚举中",
    ],
)
def test_redact_paths_leaves_ordinary_text(text: str) -> None:
    assert redact_paths(text) == text


def test_log_digest_is_short_and_stable() -> None:
    digest = log_digest("/Users/alice/a.mp4")

    assert digest.startswith(LOG_DIGEST_PREFIX)
    assert len(digest) == len(LOG_DIGEST_PREFIX) + LOG_DIGEST_HEX_CHARS
    assert digest == log_digest("/Users/alice/a.mp4")
    assert "alice" not in digest


def test_safe_text_now_redacts_unc_paths() -> None:
    payload = structured_error_payload(RuntimeError(r"failed reading \\nas01\projects\secret\a.txt"))

    assert REDACTED_PATH in payload["detail"]
    assert "nas01" not in payload["detail"]


def test_safe_text_keeps_json_escapes() -> None:
    raw = r'bad body {"a": "x\\ny"}'
    payload = structured_error_payload(RuntimeError(raw))

    assert payload["detail"] == raw
