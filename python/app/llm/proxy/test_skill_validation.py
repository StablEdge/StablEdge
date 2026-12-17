"""Q279：DAB「Skill 工具结果没通过校验」信封解析纯函数。全部合成样本。"""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from app.llm.proxy.errors import error_from_event, error_from_response
from app.llm.proxy.skill_validation import (
    CODE_ENCRYPTION_SKILL_TOOL_PAIR_INVALID,
    CODE_SKILL_VERSION_NOT_EXECUTABLE,
    CODE_TOOL_PAIR_INVALID,
    MAX_TOOL_USE_IDS,
    parse_skill_validation_error,
)
from app.llm.proxy.upstream_error import CATEGORY_DAB_ENCRYPTION_SKILL

SYNTHETIC_CODE = "SYNTHETIC_SKILL_RESULT_INVALID"


def _envelope(details: Any = None, **extra: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "error": "synthetic skill result rejected",
        "status": 400,
        "category": CATEGORY_DAB_ENCRYPTION_SKILL,
        "code": SYNTHETIC_CODE,
        "details": {} if details is None else details,
    }
    body.update(extra)
    return body


def test_root_level_array_ids_preferred_over_single() -> None:
    raw = _envelope({"tool_use_ids": ["call_a", "call_b"], "tool_use_id": "call_c"}, retryable=False)
    assert parse_skill_validation_error(raw) == (True, ["call_a", "call_b"])


def test_root_level_single_id() -> None:
    assert parse_skill_validation_error(_envelope({"tool_use_id": "call_a"})) == (True, ["call_a"])


def test_detail_nested_non_stream_body() -> None:
    raw = {"detail": _envelope({"tool_use_ids": ["call_a"]})}
    assert parse_skill_validation_error(raw) == (True, ["call_a"])


def test_error_nested_position() -> None:
    raw = {"type": "error", "error": _envelope({"tool_use_id": "call_x"})}
    assert parse_skill_validation_error(raw) == (True, ["call_x"])


def test_legacy_empty_details_matches_without_ids() -> None:
    assert parse_skill_validation_error(_envelope({})) == (True, [])
    assert parse_skill_validation_error(_envelope("not-a-mapping")) == (True, [])


def test_ids_are_deduplicated_sanitized_and_capped() -> None:
    raw = _envelope({"tool_use_ids": ["call_a", "call_a", "bad id with spaces", 7, None]})
    assert parse_skill_validation_error(raw) == (True, ["call_a"])
    many = _envelope({"tool_use_ids": [f"call_{i}" for i in range(MAX_TOOL_USE_IDS + 5)]})
    assert len(parse_skill_validation_error(many)[1]) == MAX_TOOL_USE_IDS


def test_other_category_is_not_skill_validation() -> None:
    raw = _envelope({"tool_use_id": "call_a"}, category="dab_prompt_cache_conflict")
    assert parse_skill_validation_error(raw) == (False, [])
    assert parse_skill_validation_error({"detail": "plain text"}) == (False, [])
    assert parse_skill_validation_error(None) == (False, [])


@pytest.mark.parametrize("code", [CODE_TOOL_PAIR_INVALID, CODE_ENCRYPTION_SKILL_TOOL_PAIR_INVALID])
def test_tool_pair_codes_keep_original_logic(code: str) -> None:
    """配对类是历史结构破损，换正文修不好：精确码表排除，保持原有配对修复 / 新建对话出口。"""
    raw = _envelope({"tool_use_ids": ["call_a"]}, code=code, retryable=False)
    assert parse_skill_validation_error(raw) == (False, [])
    assert parse_skill_validation_error({"detail": raw}) == (False, [])


def test_pair_like_but_unlisted_code_is_not_excluded() -> None:
    """只认显式码表：名字里带 PAIR 的新码不会被误判成配对类。"""
    raw = _envelope({"tool_use_id": "call_a"}, code="FUTURE_SKILL_TOOL_PAIR_INVALID_V2")
    assert parse_skill_validation_error(raw) == (True, ["call_a"])


def test_version_not_executable_keeps_legacy_withdrawn_flow() -> None:
    """旧版「Skill 已下线」由前端同步目录后提示重试，sidecar 不重发、不改写历史。"""
    raw = _envelope({"tool_use_id": "call_a"}, code=CODE_SKILL_VERSION_NOT_EXECUTABLE, status=409)
    assert parse_skill_validation_error(raw) == (False, [])


def test_retryable_true_is_transient_and_not_replaced() -> None:
    """瞬时故障时结果本身没问题，替换会白白丢掉它。"""
    raw = _envelope({"tool_use_id": "call_a"}, retryable=True)
    assert parse_skill_validation_error(raw) == (False, [])


def test_retryable_false_still_allows_replace_and_resend() -> None:
    raw = _envelope({"tool_use_id": "call_a"}, retryable=False)
    assert parse_skill_validation_error(raw) == (True, ["call_a"])


def test_stream_event_and_http_body_attach_ids_to_error_info() -> None:
    event = {"type": "error", **_envelope({"tool_use_ids": ["call_a"]}, retryable=False)}
    streamed = error_from_event(event)
    assert streamed.info.skill_validation_ids == ("call_a",)  # type: ignore[union-attr]
    assert "skill_validation_ids" not in streamed.info.as_payload()  # type: ignore[union-attr]

    response = httpx.Response(400, content=json.dumps({"detail": _envelope({"tool_use_id": "call_b"})}).encode())
    assert error_from_response(response).info.skill_validation_ids == ("call_b",)

    plain = error_from_event({"type": "error", "status": 400, "code": "VALIDATION_ERROR", "detail": "x"})
    assert plain.info.skill_validation_ids is None  # type: ignore[union-attr]
