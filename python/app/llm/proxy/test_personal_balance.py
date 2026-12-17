"""个人余额不足（Q-301/302）：错误帧只透传白名单内的币种和金额，其它错误码不读。

个人未实名（Q-304）同属个人身份门槛：稳定码、不自动重试、不带金额。
"""

from __future__ import annotations

import json

import httpx

from app.agent.llm_retry import classify_llm_error
from app.llm.proxy.errors import error_from_event, error_from_response, structured_error_payload
from app.llm.proxy.personal_balance import personal_balance_snapshot

CODE = "PERSONAL_BALANCE_INSUFFICIENT"


def _response(payload: dict, status: int = 402) -> httpx.Response:
    request = httpx.Request("POST", "https://backend.invalid/llm/chat/stream")
    return httpx.Response(status, content=json.dumps(payload), request=request)


def test_402_detail_amounts_reach_error_frame() -> None:
    error = error_from_response(
        _response(
            {
                "detail": {
                    "code": CODE,
                    "message": "余额不足",
                    "retryable": False,
                    "currency": "CNY",
                    "available": "-1.23",
                    "balance": "-1.23",
                    "gift_balance": "0.00",
                    "user_uuid": "should-not-pass",
                }
            }
        )
    )
    payload = structured_error_payload(error)
    assert payload["code"] == CODE
    assert payload["retryable"] is False
    assert payload["personal_balance"] == {
        "currency": "CNY",
        "available": "-1.23",
        "balance": "-1.23",
        "gift_balance": "0.00",
    }
    assert "user_uuid" not in json.dumps(payload)


def test_overdraft_estimate_fields_reach_error_frame() -> None:
    """透支保护（Q-305）拦下时多带的预估费用和可透支额度也在白名单里。"""
    error = error_from_response(
        _response(
            {
                "detail": {
                    "code": CODE,
                    "message": "this request may exceed the personal overdraft limit",
                    "retryable": False,
                    "currency": "CNY",
                    "available": "0.50000000",
                    "balance": "0.00000000",
                    "gift_balance": "0.50000000",
                    "estimated_cost": "2.61000000",
                    "overdraft_limit": "2.00000000",
                }
            }
        )
    )
    assert structured_error_payload(error)["personal_balance"] == {
        "currency": "CNY",
        "available": "0.50000000",
        "balance": "0.00000000",
        "gift_balance": "0.50000000",
        "estimated_cost": "2.61000000",
        "overdraft_limit": "2.00000000",
    }


def test_stream_event_without_status_maps_to_402_and_is_not_retried() -> None:
    error = error_from_event({"type": "error", "code": CODE, "message": "x", "currency": "CNY", "available": 0})
    payload = structured_error_payload(error)
    assert payload["status"] == 402
    assert payload["personal_balance"] == {"currency": "CNY", "available": "0"}
    assert classify_llm_error(error) is False
    assert classify_llm_error(RuntimeError(f"Backend LLM error: {CODE}")) is False


def test_nested_personal_balance_wins_over_flat_fields() -> None:
    nested = {"currency": "CNY", "available": "5.00"}
    assert personal_balance_snapshot(CODE, nested, {"currency": "USD", "available": "9"}) == nested
    wrapped = {"personal_balance": nested, "currency": "USD", "available": "9"}
    assert personal_balance_snapshot(CODE, wrapped) == nested


def test_dab_eight_decimal_amounts_pass() -> None:
    flat = {"currency": "CNY", "available": "-0.35000000", "balance": "-0.35000000", "gift_balance": "0E-8"}
    assert personal_balance_snapshot(CODE, flat) == {
        "currency": "CNY",
        "available": "-0.35000000",
        "balance": "-0.35000000",
    }


def test_real_name_required_is_stable_and_not_retried() -> None:
    real_name = "REAL_NAME_REQUIRED"
    body = {"detail": {"code": real_name, "message": "verify first", "retryable": False, "currency": "CNY"}}
    payload = structured_error_payload(error_from_response(_response(body, status=403)))
    assert payload["code"] == real_name
    assert payload["status"] == 403
    assert "personal_balance" not in payload
    event_error = error_from_event({"type": "error", "code": real_name, "message": "x"})
    assert structured_error_payload(event_error)["status"] == 403
    assert classify_llm_error(event_error) is False


def test_other_codes_and_bad_values_are_ignored() -> None:
    flat = {"currency": "CNY", "available": "1.00"}
    assert personal_balance_snapshot("QUOTA_EXHAUSTED", flat) is None
    assert personal_balance_snapshot(CODE, {"currency": "人民币", "available": "1"}) is None
    assert personal_balance_snapshot(CODE, {"currency": "CNY", "available": "1e9"}) is None
    assert personal_balance_snapshot(CODE, {"currency": "CNY", "available": True}) is None
    assert personal_balance_snapshot(CODE, {"currency": "CNY"}) is None
