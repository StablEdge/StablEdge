"""DAB 前缀冲突 409 的 ``next_free_epoch``：SSE 顶层与非流式 ``detail`` 两种信封、int 与字符串、非法值当缺失。"""

from __future__ import annotations

from typing import Any

import httpx
import pytest

from app.llm.proxy.cache_conflict import (
    NEXT_FREE_EPOCH_FIELD,
    NEXT_FREE_EPOCH_MAX,
    next_free_epoch_from,
    next_free_epoch_of,
    parse_next_free_epoch,
)
from app.llm.proxy.errors import error_from_event, error_from_response, is_prompt_cache_conflict

_NEXT_FREE = 82


def _sse_event(next_free: Any = None) -> dict[str, Any]:
    """DAB 定稿的 SSE error 事件形状：next_free_epoch 与 safe_to_rebase 平级，不在 details 里。"""
    event: dict[str, Any] = {
        "type": "error",
        "status": 409,
        "code": "cache_prefix_drift",
        "details": {"reason": "header_changed", "cache_epoch": "79"},
        "safe_to_rebase": True,
    }
    if next_free is not None:
        event[NEXT_FREE_EPOCH_FIELD] = next_free
    return event


def _response(body: dict[str, Any]) -> httpx.Response:
    request = httpx.Request("POST", "http://dab/v1/chat")
    return httpx.Response(409, json=body, request=request)


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("82", 82),
        (82, 82),
        (" 82 ", 82),
        ("1", 1),
        (str(NEXT_FREE_EPOCH_MAX), NEXT_FREE_EPOCH_MAX),
    ],
)
def test_accepts_int_and_decimal_strings(value: Any, expected: int) -> None:
    assert parse_next_free_epoch(value) == expected


@pytest.mark.parametrize(
    "value",
    [None, "", "abc", "8.2", "-1", -1, 0, "0", True, False, 8.0, "８２", NEXT_FREE_EPOCH_MAX + 1, {"v": 1}, ["82"]],
)
def test_invalid_values_are_treated_as_missing(value: Any) -> None:
    assert parse_next_free_epoch(value) is None


def test_first_envelope_with_a_valid_value_wins() -> None:
    assert next_free_epoch_from(None, {NEXT_FREE_EPOCH_FIELD: "bad"}, {NEXT_FREE_EPOCH_FIELD: "9"}) == 9
    assert next_free_epoch_from({}, None) is None


@pytest.mark.parametrize("next_free", ["82", 82])
def test_sse_error_event_carries_next_free_epoch_from_the_top_level(next_free: Any) -> None:
    error = error_from_event(_sse_event(next_free))
    assert is_prompt_cache_conflict(error)
    assert next_free_epoch_of(error) == _NEXT_FREE


def test_next_free_epoch_inside_details_is_not_read() -> None:
    event = _sse_event()
    event["details"][NEXT_FREE_EPOCH_FIELD] = "90"
    assert next_free_epoch_of(error_from_event(event)) is None


def test_sse_event_without_the_field_reports_missing() -> None:
    error = error_from_event(_sse_event())
    assert is_prompt_cache_conflict(error)
    assert next_free_epoch_of(error) is None


def test_sse_event_with_an_invalid_value_reports_missing() -> None:
    assert next_free_epoch_of(error_from_event(_sse_event("abc"))) is None


def test_non_streaming_detail_envelope() -> None:
    body = {
        "detail": {
            "code": "cache_prefix_drift",
            "detail": "historical cache prefix changed",
            "safe_to_rebase": True,
            NEXT_FREE_EPOCH_FIELD: "82",
        }
    }
    error = error_from_response(_response(body))
    assert error.info.next_free_epoch == _NEXT_FREE
    assert next_free_epoch_of(error) == _NEXT_FREE


def test_next_free_epoch_is_found_through_wrapping_exceptions() -> None:
    original = error_from_event(_sse_event("82"))
    try:
        try:
            raise original
        except Exception as exc:
            raise RuntimeError("wrapped by langchain") from exc
    except RuntimeError as wrapped:
        assert next_free_epoch_of(wrapped) == _NEXT_FREE
    assert next_free_epoch_of(None) is None
    assert next_free_epoch_of(ValueError("no info")) is None


def test_next_free_epoch_is_not_forwarded_to_the_frontend_payload() -> None:
    error = error_from_event(_sse_event("82"))
    assert NEXT_FREE_EPOCH_FIELD not in error.info.as_payload()
