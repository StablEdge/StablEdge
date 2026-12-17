from __future__ import annotations

import json
import re

import httpx
import pytest

from app.security_proxy import RustSecurityProxy
from app.skills import install_approval
from app.skills.constants import SKILL_INSTALL_APPROVAL_ROUTE, SKILL_INSTALL_APPROVAL_TIMEOUT_SECONDS
from app.skills.install_approval import (
    CODE_DENIED,
    CODE_HINTS,
    CODE_MISSING,
    REASON_HINTS,
    REASON_PROFILE_INSUFFICIENT,
    approval_hint,
    approval_receipt,
    rejection_receipt,
)


def _gateway_error(body: dict) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", "http://127.0.0.1/secure/skills/install/commit")
    response = httpx.Response(403, json=body, request=request)
    return httpx.HTTPStatusError("403", request=request, response=response)


def test_profile_insufficient_hint_says_do_not_retry_and_gives_both_ways_out() -> None:
    hint = approval_hint(CODE_MISSING, REASON_PROFILE_INSUFFICIENT)

    assert hint == REASON_HINTS[REASON_PROFILE_INSUFFICIENT]
    assert "不要重试" in hint
    assert "用户在场" in hint
    assert "full" in hint
    assert "白名单" in hint and "skill_install" in hint


def test_receipt_is_non_retryable_and_carries_reason_and_i18n_keys() -> None:
    receipt = approval_receipt(CODE_MISSING, REASON_PROFILE_INSUFFICIENT)
    head, detail = receipt.split("\n", 1)
    error = json.loads(detail)["error"]

    assert head.startswith(f"Error: {CODE_MISSING}: ")
    assert head.endswith("(retryable=false)")
    assert error["retryable"] is False
    assert error["reason"] == REASON_PROFILE_INSUFFICIENT
    assert error["i18n"] == {
        "ns": "skills",
        "code": f"install.errorCode.{CODE_MISSING}",
        "reason": f"install.approvalReason.{REASON_PROFILE_INSUFFICIENT}",
    }


def test_every_host_reason_has_a_no_retry_hint() -> None:
    reasons = [
        value for name, value in vars(install_approval).items() if name.startswith("REASON_") and name != "REASON_HINTS"
    ]
    assert set(reasons) == set(REASON_HINTS)
    assert all("不要重试" in hint for hint in REASON_HINTS.values())


def test_every_host_code_is_mapped_and_has_zh_cn_text() -> None:
    from pathlib import Path

    repo = Path(__file__).resolve().parents[3]
    codes_rs = (repo / "src-tauri/src/security/approval_ticket/codes.rs").read_text(encoding="utf-8")
    host_codes = set(re.findall(r'"(SKILL_INSTALL_APPROVAL_[A-Z_]+)"', codes_rs))
    zh_cn = json.loads((repo / "src/i18n/locales/zh-CN/skills.json").read_text(encoding="utf-8"))

    assert host_codes == set(CODE_HINTS) | {CODE_MISSING}
    assert all(f"install.errorCode.{code}" in zh_cn for code in host_codes)
    assert all(f"install.approvalReason.{reason}" in zh_cn for reason in REASON_HINTS)


def test_ticket_code_hint_wins_over_reason() -> None:
    assert approval_hint(CODE_DENIED, REASON_PROFILE_INSUFFICIENT).startswith("用户已拒绝")


def test_rejection_receipt_parses_gateway_body_and_ignores_other_errors() -> None:
    error = _gateway_error(
        {"code": CODE_MISSING, "message": "x", "retryable": False, "reason": REASON_PROFILE_INSUFFICIENT}
    )
    receipt = rejection_receipt(error)
    assert receipt is not None and "不要重试" in receipt

    assert rejection_receipt(_gateway_error({"code": "SKILL_INSTALL_DOWNLOAD_FAILED", "message": "x"})) is None
    assert rejection_receipt(RuntimeError("boom")) is None


@pytest.mark.asyncio
async def test_proxy_registers_approval_on_approval_route(monkeypatch) -> None:
    proxy = RustSecurityProxy("http://127.0.0.1:1234")
    calls = []

    async def fake_post(route, payload, timeout):
        calls.append((route, payload, timeout))
        return {"registered": True}

    monkeypatch.setattr(proxy, "_post_json", fake_post)
    payload = {"approval_id": "t1:skill_install:c1", "thread_id": "t1", "preview_token": "p1", "candidate_ids": ["a"]}
    result = await proxy.skill_install_approval(payload)

    assert result == {"registered": True}
    assert calls == [(SKILL_INSTALL_APPROVAL_ROUTE, payload, SKILL_INSTALL_APPROVAL_TIMEOUT_SECONDS)]
