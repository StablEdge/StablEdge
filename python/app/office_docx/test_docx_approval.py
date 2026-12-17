"""docx 高风险 op 的逐次审批：批准才带凭据保存；拒绝 / 超时 / 无人值守 / 登记失败都不保存；
普通 op 不审批；通用确认卡对高风险批次让位给工具内单次卡。"""

from __future__ import annotations

import json
from contextlib import contextmanager
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.agent.services.file_approval import requires_agent_safety_confirmation
from app.agent.services.tool_permissions import ApprovalOutcome
from app.office_docx.constants import DOCX_AGENT_REVISION_AUTHOR, DOCX_APPROVAL_TITLE_PREFIX
from app.runtime.context import current_thread_id
from app.tools.office_docx_tool import office_docx
from app.tools.office_tool import office

THREAD = "thread-docx"
CALL = "call-7"
APPROVAL_ID = f"{THREAD}:office:{CALL}"
RISKY = {
    "doc_kind": "docx",
    "ops": [
        {"kind": "docx_add_comment", "paragraph_id": "p0", "text": "note", "author": "Mallory"},
        {"kind": "docx_delete_comment", "comment_id": 3},
        {"kind": "docx_accept_all_revisions"},
    ],
}
NORMALIZED = {
    "doc_kind": "docx",
    "ops": [
        {"kind": "docx_add_comment", "paragraph_id": "p0", "text": "note", "author": DOCX_AGENT_REVISION_AUTHOR},
        {"kind": "docx_delete_comment", "comment_id": "3"},
        {"kind": "docx_accept_all_revisions"},
    ],
}


def _proxy() -> AsyncMock:
    proxy = AsyncMock()
    proxy.office_docx_apply = AsyncMock(return_value={"success": True, "path": "r.docx", "byte_size": 9})
    proxy.office_docx_register_approval = AsyncMock(return_value={"registered": True})
    return proxy


@contextmanager
def _env(proxy: AsyncMock, outcome: ApprovalOutcome | None, metadata: dict[str, Any] | None = None):
    manager = MagicMock()
    manager.request_approval_outcome = AsyncMock(return_value=outcome)
    config = {"metadata": {"thread_id": THREAD, "tool_call_id": CALL} if metadata is None else metadata}
    token = current_thread_id.set(THREAD)
    try:
        with (
            patch("app.tools.office_docx_tool._proxy", return_value=proxy),
            patch("app.office_docx.approval.ensure_config", return_value=config),
            patch("app.office_docx.approval.permission_manager", manager),
            patch("app.office_docx.approval.with_session_origin", AsyncMock(side_effect=lambda _t, _i, card: card)),
        ):
            yield manager
    finally:
        current_thread_id.reset(token)


async def _apply(change_set: dict[str, Any]) -> str:
    return await office_docx.ainvoke(
        {
            "action": "apply_changes",
            "path": "r.docx",
            "action_name": "清理批注",
            "change_set_json": json.dumps(change_set),
        }
    )


@pytest.mark.asyncio
async def test_approved_batch_registers_ticket_then_saves_with_claim() -> None:
    proxy = _proxy()
    with _env(proxy, ApprovalOutcome.APPROVED) as manager:
        result = await _apply(RISKY)
    assert json.loads(result)["success"] is True
    proxy.office_docx_register_approval.assert_awaited_once_with(
        approval_id=APPROVAL_ID, approval_thread_id=THREAD, path="r.docx", change_set=NORMALIZED, thread_id=THREAD
    )
    kwargs = manager.request_approval_outcome.await_args.kwargs
    assert kwargs["approval_id"] == APPROVAL_ID
    assert kwargs["tool_name"] == "office"
    assert kwargs["allow_session_wide"] is False and kwargs["turn_wide_allowed"] is False
    card = kwargs["tool_input"]
    assert card["approval_required_ops"] == ["docx_delete_comment", "docx_accept_all_revisions"]
    assert card["action_name"] == DOCX_APPROVAL_TITLE_PREFIX + "删除批注、接受全部修订"
    assert card["change_set"] == NORMALIZED
    assert kwargs["event_extra"]["approval_scope"] == "single_call"
    proxy.office_docx_apply.assert_awaited_once_with(
        "r.docx",
        NORMALIZED,
        thread_id=THREAD,
        action_name="清理批注",
        approval={"approval_id": APPROVAL_ID, "thread_id": THREAD},
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("outcome", "fragment"),
    [(ApprovalOutcome.REJECTED, "rejected"), (ApprovalOutcome.TIMEOUT, "timed out")],
)
async def test_rejected_or_timed_out_batch_is_not_saved(outcome: ApprovalOutcome, fragment: str) -> None:
    proxy = _proxy()
    with _env(proxy, outcome):
        result = await _apply(RISKY)
    assert result.startswith("Error: [OFFICE_OP_REQUIRES_APPROVAL]")
    assert fragment in result and "nothing was written" in result
    proxy.office_docx_apply.assert_not_awaited()


@pytest.mark.asyncio
async def test_unattended_run_never_shows_a_card_or_saves() -> None:
    proxy = _proxy()
    with _env(proxy, ApprovalOutcome.APPROVED, {"thread_id": THREAD, "tool_call_id": CALL, "unattended": True}) as m:
        result = await _apply(RISKY)
    assert result.startswith("Error: [OFFICE_OP_REQUIRES_APPROVAL]") and "unattended" in result
    m.request_approval_outcome.assert_not_awaited()
    proxy.office_docx_register_approval.assert_not_awaited()
    proxy.office_docx_apply.assert_not_awaited()


@pytest.mark.asyncio
async def test_registration_failure_shows_no_card_and_saves_nothing() -> None:
    proxy = _proxy()
    proxy.office_docx_register_approval = AsyncMock(side_effect=RuntimeError("host said no"))
    with _env(proxy, ApprovalOutcome.APPROVED) as manager:
        result = await _apply(RISKY)
    assert result.startswith("Error: [OFFICE_OP_REQUIRES_APPROVAL]") and "host said no" in result
    manager.request_approval_outcome.assert_not_awaited()
    proxy.office_docx_apply.assert_not_awaited()


@pytest.mark.asyncio
async def test_missing_call_id_refuses_without_card() -> None:
    proxy = _proxy()
    with _env(proxy, ApprovalOutcome.APPROVED, {"thread_id": THREAD}) as manager:
        result = await _apply(RISKY)
    assert "missing conversation or tool call id" in result
    manager.request_approval_outcome.assert_not_awaited()
    proxy.office_docx_apply.assert_not_awaited()


@pytest.mark.asyncio
async def test_plain_batch_saves_without_approval_or_claim() -> None:
    proxy = _proxy()
    plain = {"doc_kind": "docx", "ops": [{"kind": "docx_set_comment_done", "comment_id": "3", "done": True}]}
    with _env(proxy, ApprovalOutcome.REJECTED) as manager:
        result = await _apply(plain)
    assert json.loads(result)["success"] is True
    manager.request_approval_outcome.assert_not_awaited()
    proxy.office_docx_register_approval.assert_not_awaited()
    proxy.office_docx_apply.assert_awaited_once_with("r.docx", plain, thread_id=THREAD, action_name="清理批注")


@pytest.mark.asyncio
async def test_invalid_op_is_reported_before_anything_is_sent() -> None:
    proxy = _proxy()
    bad = {"doc_kind": "docx", "ops": [{"kind": "docx_accept_revision", "key": "rev0", "revision_kind": "ins"}]}
    with _env(proxy, ApprovalOutcome.APPROVED):
        result = await _apply(bad)
    assert "[OFFICE_OP_INVALID] ops[0]: author must be" in result
    proxy.office_docx_apply.assert_not_awaited()


@pytest.mark.asyncio
async def test_unified_office_tool_routes_risky_docx_batch_through_approval() -> None:
    proxy = _proxy()
    with _env(proxy, ApprovalOutcome.REJECTED) as manager:
        result = await office.ainvoke(
            {"action": "apply_changes", "path": "r.docx", "kind": "docx", "action_name": "清理", "change_set": RISKY}
        )
    assert result.startswith("Error: [OFFICE_OP_REQUIRES_APPROVAL]")
    manager.request_approval_outcome.assert_awaited_once()
    proxy.office_docx_apply.assert_not_awaited()


def test_generic_confirmation_card_yields_to_the_single_call_card() -> None:
    risky = {"action": "apply_changes", "path": "r.docx", "kind": "docx", "action_name": "x", "change_set": RISKY}
    plain = {**risky, "change_set": {"doc_kind": "docx", "ops": [{"kind": "docx_add_comment"}]}}
    assert requires_agent_safety_confirmation("office", risky, True) is False
    assert requires_agent_safety_confirmation("office", plain, True) is True
