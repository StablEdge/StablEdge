"""平台令牌前缀：跨进程常量一致性 + 按值形状脱敏（日志文本与插件工具值）。"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from app.agent.services.plugin_redaction import redact_tool_value, sanitize_tool_output
from app.logging_constants import PLATFORM_TOKEN_PREFIXES
from app.logging_redaction import REDACTED, redact_credentials, redact_sensitive

EXPECTED_PREFIXES = (
    "ghp_",
    "gho_",
    "ghu_",
    "ghs_",
    "ghr_",
    "github_pat_",
    "glpat-",
    "gloas-",
    "glrt-",
)
TOKEN_BODY = "A1b2C3d4E5f6G7h8I9j0_k-L"
RUST_REDACTION_RS = Path(__file__).resolve().parents[2] / "src-tauri" / "src" / "security" / "redaction.rs"
_RUST_ARRAY_RE = re.compile(r"pub const PLATFORM_TOKEN_PREFIXES: \[&str; \d+\] = \[(.*?)\];", re.DOTALL)
TS_REDACT = Path(__file__).resolve().parents[2] / "src" / "platform" / "redact.ts"
_TS_ARRAY_RE = re.compile(r"export const PLATFORM_TOKEN_PREFIXES = \[(.*?)\] as const;", re.DOTALL)


def test_prefixes_equal_the_agreed_values() -> None:
    assert PLATFORM_TOKEN_PREFIXES == EXPECTED_PREFIXES


def test_prefixes_equal_the_rust_constant() -> None:
    match = _RUST_ARRAY_RE.search(RUST_REDACTION_RS.read_text(encoding="utf-8"))
    assert match, "Rust PLATFORM_TOKEN_PREFIXES not found"
    assert tuple(re.findall(r'"([^"]*)"', match.group(1))) == PLATFORM_TOKEN_PREFIXES


def test_prefixes_equal_the_ts_constant() -> None:
    match = _TS_ARRAY_RE.search(TS_REDACT.read_text(encoding="utf-8"))
    assert match, "TS PLATFORM_TOKEN_PREFIXES not found"
    assert tuple(re.findall(r'"([^"]*)"', match.group(1))) == PLATFORM_TOKEN_PREFIXES


@pytest.mark.parametrize("prefix", EXPECTED_PREFIXES)
def test_platform_tokens_in_plain_text_are_redacted(prefix: str) -> None:
    token = f"{prefix}{TOKEN_BODY}"
    assert redact_credentials(f"pushed with {token} done") == f"pushed with {REDACTED} done"
    assert token not in redact_sensitive(f"log line {token}")


def test_short_prefix_words_are_kept() -> None:
    raw = "ghp_short glpat-abc github_pat_x"
    assert redact_credentials(raw) == raw


@pytest.mark.parametrize("prefix", ["ghp_", "github_pat_", "glpat-"])
def test_platform_tokens_under_a_plain_key_field_are_redacted(prefix: str) -> None:
    token = f"{prefix}{TOKEN_BODY}"
    assert redact_tool_value({"key": token}) == {"key": REDACTED}
    assert token not in sanitize_tool_output(json.dumps({"ok": True, "key": token}))


def test_key_press_value_is_kept_byte_identical() -> None:
    raw = json.dumps({"ok": True, "key": "enter"})
    assert redact_tool_value({"key": "enter"}) == {"key": "enter"}
    assert sanitize_tool_output(raw) == raw
