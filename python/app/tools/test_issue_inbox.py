"""``issue`` 工具「同事待办」七个动作（接口 v1 §2.2、§2.3、§7.1）：

- 三个列表转调 ``/secure/issue/inbox``，原样列出宿主包好边界的文本，带截断、降级与边界说明；
- 四个会动手的动作：没有在场用户时不出卡、不打宿主；宿主说不在待处理（含已自动接收）时不出卡；
  卡上的执行方式取宿主现算值，Agent 的参数改不了；只认确认标记，取消 / 失败 / 超时如实回给模型。
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest

from app.agent.services.unattended_policy import META_UNATTENDED, current_unattended
from app.runtime.context import current_thread_id
from app.tools import ask_user_tool, card_mirror_summary, issue_inbox_actions, issue_tool
from app.tools.issue_inbox_cards import CardArgs, card_payload, mirror_summary, validate
from app.tools.issue_inbox_constants import (
    CARD_TASK_ACTION_KEY,
    INPUT_KIND_TASK_ACTION_CONFIRM,
    ISSUE_ACTION_ARGUMENT_INVALID,
    ISSUE_ACTION_NEEDS_CONFIRMATION,
    ISSUE_INBOX_ROUTE,
    TASK_ACTION_CANCELLED,
    TASK_ACTION_DONE,
    TASK_ACTION_FAILED,
    TASK_ACTION_MARKERS,
)
from app.tools.issue_inbox_render import render_list

WRAPPED_TITLE = "<<EXTERNAL-DATA-x>>整理发版清单<</EXTERNAL-DATA-x>>"
ITEM = {
    "key": "colleague_task:s-1",
    "source": "colleague_task",
    "ref": {"shareUuid": "s-1"},
    "title": WRAPPED_TITLE,
    "from": {"kind": "colleague", "uuid": "u-chen", "display": "陈思远"},
    "createdAt": 1_795_000_000_000,
    "dueAt": None,
    "state": "pending",
    "exec_preview": {"silent": True, "reason": "vertical_superior"},
}
AUTO = {
    "key": "external:in-9",
    "source": "external",
    "ref": {"intakeId": "in-9"},
    "title": "白屏",
    "from": {"kind": "external", "display": "octocat"},
    "createdAt": 1_795_000_000_000,
    "dueAt": None,
    "state": "auto_accepted",
    "autoReason": "intake_rule",
    "issueId": "iss-9",
}
CARD = {"title": "整理发版清单", "from": "陈思远", "due_at": 1_795_100_000_000}
REVIEW = {
    "issue_id": "iss-2",
    "title": "修登录",
    "status": "awaiting_review",
    "assignee": {"kind": "colleague", "display": "Alice"},
    "due_at": None,
    "updated_at": 1,
    "submitted_by": {"kind": "colleague", "display": "Alice"},
    "submitted_at": 1_795_000_000_000,
    "review_via": "colleague",
}


class _Host:
    """替身宿主：记下请求；``error`` 非空时按宿主拒绝处理。"""

    def __init__(self, error: str = "") -> None:
        self.error = error
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def __call__(self, thread_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        self.calls.append((thread_id, dict(payload)))
        if self.error:
            raise issue_inbox_actions.InboxHostError(self.error)
        action = payload["action"]
        if action == "list_inbox":
            return {
                "items": [ITEM, AUTO],
                "total": 3,
                "more": 1,
                "note": "还有 1 条没列出",
                "untrusted_note": "N",
            }
        if action == "inbox_item":
            return {"item": ITEM, "card": CARD, "untrusted_note": "N"}
        if action == "review_item":
            return {"issue": REVIEW, "card": {"title": "修登录", "from": "Alice", "due_at": None}}
        return {"issues": [REVIEW], "total": 1, "more": 0, "untrusted_note": "N"}


class _Card:
    """替身 ``dispatch_and_wait``：记下卡片，按预设标记作答；``marker=None`` 表示超时。"""

    def __init__(self, marker: str | None, receipt: str = "") -> None:
        self.marker = marker
        self.receipt = receipt
        self.cards: list[list[dict[str, Any]]] = []

    async def __call__(self, question_id: str, questions: list[dict[str, Any]], *_: Any) -> str | None:
        self.cards.append(questions)
        if self.marker is None:
            return None
        item = {"question_id": question_id, "selected": [self.marker], "free_text": self.receipt}
        return json.dumps({"answers": [item]})


@pytest.fixture
def host(monkeypatch: pytest.MonkeyPatch) -> _Host:
    fake = _Host()
    monkeypatch.setattr(issue_inbox_actions, "call_inbox", fake)
    return fake


def _install_card(monkeypatch: pytest.MonkeyPatch, marker: str | None, receipt: str = "") -> _Card:
    fake = _Card(marker, receipt)
    monkeypatch.setattr(ask_user_tool, "dispatch_and_wait", fake)
    return fake


def _invoke(args: dict[str, Any], metadata: dict[str, Any] | None = None) -> str:
    token = current_thread_id.set("thread-a")
    try:
        tool = issue_tool.create_issue_tool()
        return asyncio.run(tool.ainvoke(args, config={"metadata": metadata or {}}))
    finally:
        current_thread_id.reset(token)


def test_card_kind_only_accepts_markers_and_is_mirrored() -> None:
    assert ask_user_tool._ACK_ONLY_MARKERS[INPUT_KIND_TASK_ACTION_CONFIRM] == TASK_ACTION_MARKERS
    question = {
        "input_kind": INPUT_KIND_TASK_ACTION_CONFIRM,
        CARD_TASK_ACTION_KEY: {"action": "accept", "preview": CARD},
    }
    spec = card_mirror_summary.card_spec([question])
    assert spec is not None and spec.summary == "接受 · 整理发版清单"
    assert mirror_summary({"input_kind": "text"}) == ""


def test_list_inbox_goes_to_inbox_route_and_keeps_wrapped_text(host: _Host) -> None:
    text = _invoke({"action": "list_inbox", "limit": 2})
    assert host.calls == [("thread-a", {"action": "list_inbox", "limit": 2})]
    assert "[colleague_task:s-1]" in text and WRAPPED_TITLE in text
    assert "接受后静默执行" in text and "派发人是上级" in text
    assert "已按待接受规则自动接收（任务 iss-9）" in text
    assert "还有 1 条没列出" in text and text.endswith("N")
    assert ISSUE_INBOX_ROUTE == "/secure/issue/inbox"


def test_empty_list_still_reports_degraded() -> None:
    text = render_list("list_inbox", {"items": [], "degraded": "colleague_tasks_unavailable"})
    assert text.startswith("没有等你接的任务。") and "没读到同事派来的任务" in text


def test_list_review_shows_issue_id_and_route(host: _Host) -> None:
    text = _invoke({"action": "list_review"})
    assert "[iss-2] 修登录" in text and "同事交回：同事 Alice" in text


@pytest.mark.parametrize(
    ("args", "fragment"),
    [
        (CardArgs("accept"), "item_key"),
        (CardArgs("approve"), "issue_id"),
        (CardArgs("decline", item_key="k"), "reason"),
        (CardArgs("return", issue_id="i"), "reason"),
        (CardArgs("decline", item_key="k", reason="x" * 501), "500"),
        (CardArgs("decline", item_key="k", reason="x", comment="c"), "comment"),
        (CardArgs("approve", issue_id="i", to_thread="new"), "to_thread"),
        (CardArgs("accept", item_key="k", to_thread="other"), "to_thread"),
    ],
)
def test_validate_rejects_bad_arguments(args: CardArgs, fragment: str) -> None:
    assert fragment in validate(args)


@pytest.mark.parametrize(
    "metadata",
    [{META_UNATTENDED: True}, {"surface": "remote"}, {"task_builder": True}],
    ids=["unattended", "remote-channel", "task-canvas"],
)
def test_no_present_user_refuses_without_host_or_card(monkeypatch, host: _Host, metadata) -> None:
    card = _install_card(monkeypatch, TASK_ACTION_DONE)
    result = json.loads(_invoke({"action": "accept", "item_key": "colleague_task:s-1"}, metadata))
    assert result["error"]["code"] == ISSUE_ACTION_NEEDS_CONFIRMATION
    assert host.calls == [] and card.cards == []


def test_unattended_context_var_refuses(monkeypatch, host: _Host) -> None:
    card = _install_card(monkeypatch, TASK_ACTION_DONE)
    token = current_unattended.set(True)
    try:
        result = json.loads(_invoke({"action": "approve", "issue_id": "iss-2"}))
    finally:
        current_unattended.reset(token)
    assert result["error"]["code"] == ISSUE_ACTION_NEEDS_CONFIRMATION and card.cards == []


def test_auto_accepted_item_returns_not_pending_without_card(monkeypatch) -> None:
    fake = _Host("Validation error: ISSUE_ITEM_NOT_PENDING: 这一条已经自动接收，不用再处理 (key=iss-9)")
    monkeypatch.setattr(issue_inbox_actions, "call_inbox", fake)
    card = _install_card(monkeypatch, TASK_ACTION_DONE)
    result = json.loads(_invoke({"action": "decline", "item_key": "external:in-9", "reason": "不做"}))
    assert result["error"]["code"] == "ISSUE_ITEM_NOT_PENDING"
    assert fake.calls[0][1] == {"action": "inbox_item", "item_key": "external:in-9", "intent": "decline"}
    assert card.cards == []


def test_accept_card_uses_host_exec_preview_and_raw_preview(monkeypatch, host: _Host) -> None:
    card = _install_card(monkeypatch, TASK_ACTION_DONE, receipt="已接受，交给本对话")
    result = json.loads(_invoke({"action": "accept", "item_key": "colleague_task:s-1"}))
    assert result == {
        "ok": True,
        "status": "done",
        "message": issue_inbox_actions.MSG_DONE,
        "receipt": "已接受，交给本对话",
    }
    question = card.cards[0][0]
    spec = question[CARD_TASK_ACTION_KEY]
    assert question["input_kind"] == INPUT_KIND_TASK_ACTION_CONFIRM
    assert spec["exec_preview"] == ITEM["exec_preview"] and spec["to_thread"] == "this"
    assert spec["preview"] == CARD and "EXTERNAL-DATA" not in question["question"]
    assert host.calls[0][1]["intent"] == "accept"


def test_agent_cannot_override_exec_preview() -> None:
    lapsed = {"silent": False, "reason": "relation_unknown"}
    host_reply = {"item": {**ITEM, "exec_preview": lapsed}, "card": CARD}
    payload = card_payload(CardArgs("accept", item_key="k"), host_reply, "thread-a", "this")
    assert payload["exec_preview"] == lapsed


def test_would_accept_reads_host_camel_case_field() -> None:
    """宿主条目的字段是 ``wouldAccept``（接口 §5，金样同款）；列表说明与卡上的提示都从这里来。"""
    flagged = {**ITEM, "wouldAccept": True}
    assert "自动模式下会接收" in render_list("list_inbox", {"items": [flagged]})
    assert "自动模式下会接收" not in render_list("list_inbox", {"items": [ITEM]})
    host_reply = {"item": flagged, "card": CARD}
    payload = card_payload(CardArgs("accept", item_key="k"), host_reply, "thread-a", "this")
    assert payload["would_accept"] is True
    payload = card_payload(CardArgs("accept", item_key="k"), {"item": ITEM, "card": CARD}, "thread-a", "this")
    assert payload["would_accept"] is False


@pytest.mark.parametrize(
    ("marker", "receipt", "status", "code"),
    [
        (TASK_ACTION_CANCELLED, "", "cancelled", None),
        (TASK_ACTION_FAILED, "ISSUE_ITEM_NOT_PENDING: 已自动接收", "failed", "ISSUE_ITEM_NOT_PENDING"),
        (None, "", "timeout", None),
    ],
)
def test_card_outcomes_are_reported(monkeypatch, host: _Host, marker, receipt, status, code) -> None:
    _install_card(monkeypatch, marker, receipt)
    result = json.loads(_invoke({"action": "return", "issue_id": "iss-2", "reason": "缺截图"}))
    assert result["ok"] is True and result["status"] == status
    assert result.get("code") == code
    assert host.calls[0][1] == {"action": "review_item", "issue_id": "iss-2"}


def test_approve_receipt_carries_the_comment_actually_sent(monkeypatch, host: _Host) -> None:
    """本人在卡上改过留言、或通过成功但留言没发出时，回执原样带回给模型（用户 11-19 定）。"""
    receipt = "approve\nmessage_failed: SHARE_REVOKED\nmessage: 改过的留言"
    _install_card(monkeypatch, TASK_ACTION_DONE, receipt)
    result = json.loads(_invoke({"action": "approve", "issue_id": "iss-2", "comment": "原留言"}))
    assert result["status"] == "done"
    assert result["receipt"] == receipt
    assert "code" not in result


def test_bad_arguments_do_not_reach_host(monkeypatch, host: _Host) -> None:
    card = _install_card(monkeypatch, TASK_ACTION_DONE)
    result = json.loads(_invoke({"action": "decline", "item_key": "external:in-1"}))
    assert result["error"]["code"] == ISSUE_ACTION_ARGUMENT_INVALID
    assert host.calls == [] and card.cards == []
