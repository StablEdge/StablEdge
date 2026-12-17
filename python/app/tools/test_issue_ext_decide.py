"""``issue action=decide_external``（0.4.7 P6）：本地参数、远端 / 任务画布 fail-closed、安全确认关着或无人值守
走宿主无确认执行、宿主要卡时改出卡、check 已定直接回结果、平台不允许时给外链、确认卡的作答。"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest

from app.agent.services.unattended_constants import ISSUE_UNATTENDED_ACTIONS
from app.runtime.context import current_thread_id
from app.tools import ask_user_tool, issue_ext_decide, issue_tool
from app.tools.issue_ext_decide_constants import (
    ACTION_DECIDE_EXTERNAL,
    ISSUE_EXT_DECIDE_CARD_REQUIRED,
    ISSUE_EXT_NOT_DECIDABLE,
    MODE_CHECK,
    MODE_EXECUTE,
    STATUS_HANDLED_BY_OTHER,
)
from app.tools.issue_inbox_cards import mirror_summary
from app.tools.issue_inbox_constants import (
    ISSUE_ACTION_ARGUMENT_INVALID,
    ISSUE_ACTION_NEEDS_CONFIRMATION,
    TASK_ACTION_CANCELLED,
    TASK_ACTION_DONE,
)

URL = "https://approvals.example.com/a1"
CHECK = {
    "platform": "some_source",
    "title": "差旅报销",
    "from": "张三",
    "due_at": 1_700_000_000_000,
    "decidable": True,
    "url": URL,
    "decided": None,
}
DONE = {
    "decision_id": "extd_1",
    "platform": "some_source",
    "external_id": "a1",
    "intake_id": "in1",
    "issue_id": None,
    "state": "succeeded",
    "replayed": False,
}
SAFETY_OFF = {"agent_safety_confirmation_enabled": False}
UNATTENDED = {"unattended": True, "unattended_profile": "full"}


class _Host:
    def __init__(self, replies: dict[str, Any]) -> None:
        self.replies = replies
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def __call__(self, thread_id: str, args: Any, mode: str) -> dict[str, Any]:
        self.calls.append((mode, {"thread": thread_id, "decision": args.decision, "intake_id": args.intake_id}))
        reply = self.replies[mode]
        if isinstance(reply, str):
            raise issue_ext_decide.DecideHostError(reply)
        return reply

    def modes(self) -> list[str]:
        return [mode for mode, _ in self.calls]


class _Card:
    def __init__(self, marker: str | None, receipt: str = "") -> None:
        self.marker = marker
        self.receipt = receipt
        self.questions: list[dict[str, Any]] = []

    async def __call__(self, question_id: str, questions: list[dict[str, Any]]) -> str | None:
        self.questions.extend(questions)
        if self.marker is None:
            return None
        answer = {"question_id": question_id, "selected": [self.marker], "free_text": self.receipt}
        return json.dumps({"answers": [answer]})


def _install(
    monkeypatch: pytest.MonkeyPatch, replies: dict[str, Any], card: _Card | None = None
) -> tuple[_Host, _Card]:
    host = _Host(replies)
    card = card or _Card(TASK_ACTION_DONE, "succeeded")
    monkeypatch.setattr(issue_ext_decide, "call_decide", host)
    monkeypatch.setattr(ask_user_tool, "dispatch_and_wait", card)
    return host, card


def _invoke(args: dict[str, Any], metadata: dict[str, Any] | None = None) -> dict[str, Any]:
    token = current_thread_id.set("thread-a")
    try:
        tool = issue_tool.create_issue_tool()
        call = tool.ainvoke({"action": ACTION_DECIDE_EXTERNAL, **args}, config={"metadata": metadata or {}})
        text = asyncio.run(call)
    finally:
        current_thread_id.reset(token)
    return json.loads(text)


APPROVE = {"intake_id": "in1", "decision": "approve"}


@pytest.mark.parametrize(
    "args",
    [
        {"decision": "approve"},
        {"intake_id": "in1", "issue_id": "is1", "decision": "approve"},
        {"intake_id": "in1"},
        {"intake_id": "in1", "decision": "reject"},
        {"intake_id": "in1", "decision": "reject", "reason": "字" * 501},
    ],
)
def test_bad_arguments_refused_locally(monkeypatch: pytest.MonkeyPatch, args: dict[str, Any]) -> None:
    host, card = _install(monkeypatch, {})
    out = _invoke(args, SAFETY_OFF)
    assert out["error"]["code"] == ISSUE_ACTION_ARGUMENT_INVALID
    assert host.calls == [] and card.questions == []


@pytest.mark.parametrize(
    "metadata", [{"surface": "remote"}, {"task_builder": True}, {"surface": "remote", **SAFETY_OFF}]
)
def test_remote_and_task_canvas_are_refused_without_host_call(
    monkeypatch: pytest.MonkeyPatch, metadata: dict[str, Any]
) -> None:
    host, _ = _install(monkeypatch, {})
    out = _invoke(APPROVE, metadata)
    assert out["error"]["code"] == ISSUE_ACTION_NEEDS_CONFIRMATION
    assert host.calls == []


@pytest.mark.parametrize("metadata", [SAFETY_OFF, UNATTENDED])
def test_safety_off_or_unattended_executes_without_a_card(
    monkeypatch: pytest.MonkeyPatch, metadata: dict[str, Any]
) -> None:
    host, card = _install(monkeypatch, {MODE_EXECUTE: DONE})
    out = _invoke(APPROVE, metadata)
    assert out["ok"] is True and out["status"] == "done"
    assert host.modes() == [MODE_EXECUTE]
    assert host.calls[0][1] == {"thread": "thread-a", "decision": "approve", "intake_id": "in1"}
    assert card.questions == []


def test_host_refusal_passes_through(monkeypatch: pytest.MonkeyPatch) -> None:
    refusal = f"{ISSUE_ACTION_NEEDS_CONFIRMATION}: 这个会话里没有在场的本人能确认"
    host, card = _install(monkeypatch, {MODE_EXECUTE: refusal})
    out = _invoke(APPROVE, {"unattended": True, "unattended_profile": "workspace-write"})
    assert out["error"]["code"] == ISSUE_ACTION_NEEDS_CONFIRMATION
    assert host.modes() == [MODE_EXECUTE] and card.questions == []


def test_card_required_falls_back_to_the_card(monkeypatch: pytest.MonkeyPatch) -> None:
    host, card = _install(monkeypatch, {MODE_EXECUTE: f"{ISSUE_EXT_DECIDE_CARD_REQUIRED}: 要出卡", MODE_CHECK: CHECK})
    out = _invoke(APPROVE, SAFETY_OFF)
    assert host.modes() == [MODE_EXECUTE, MODE_CHECK]
    assert out["status"] == "done" and out["receipt"] == "succeeded"
    assert len(card.questions) == 1


def test_card_required_while_unattended_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    host, card = _install(monkeypatch, {MODE_EXECUTE: f"{ISSUE_EXT_DECIDE_CARD_REQUIRED}: 要出卡"})
    out = _invoke(APPROVE, UNATTENDED)
    assert out["error"]["code"] == ISSUE_ACTION_NEEDS_CONFIRMATION
    assert host.modes() == [MODE_EXECUTE] and card.questions == []


def test_safety_on_checks_then_shows_the_card(monkeypatch: pytest.MonkeyPatch) -> None:
    host, card = _install(monkeypatch, {MODE_CHECK: CHECK})
    out = _invoke({"intake_id": "in1", "decision": "reject", "reason": " 预算超了 "})
    assert host.modes() == [MODE_CHECK]
    assert out["ok"] is True and out["status"] == "done"
    question = card.questions[0]
    assert question["input_kind"] == "task_action_confirm"
    spec = question["task_action"]
    assert spec["action"] == ACTION_DECIDE_EXTERNAL
    assert (spec["decision"], spec["intake_id"], spec["reason"]) == ("reject", "in1", "预算超了")
    assert spec["preview"] == {"title": "差旅报销", "from": "张三", "due_at": CHECK["due_at"]}
    assert spec["url"] == URL and spec["thread_id"] == "thread-a"
    assert "差旅报销" in question["question"]
    assert mirror_summary(question).endswith("差旅报销")


def test_cancelled_card_does_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    _install(monkeypatch, {MODE_CHECK: CHECK}, _Card(TASK_ACTION_CANCELLED))
    assert _invoke(APPROVE)["status"] == "cancelled"


def test_card_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    _install(monkeypatch, {MODE_CHECK: CHECK}, _Card(None))
    assert _invoke(APPROVE)["status"] == "timeout"


def test_already_decided_returns_the_result_without_a_card(monkeypatch: pytest.MonkeyPatch) -> None:
    host, card = _install(monkeypatch, {MODE_CHECK: {**CHECK, "decided": {**DONE, "replayed": True}}})
    out = _invoke(APPROVE)
    assert out["ok"] is True and out["status"] == "done"
    assert card.questions == [] and host.modes() == [MODE_CHECK]


def test_not_decidable_returns_the_platform_link(monkeypatch: pytest.MonkeyPatch) -> None:
    _, card = _install(monkeypatch, {MODE_CHECK: {**CHECK, "decidable": False}})
    out = _invoke(APPROVE)
    assert out["ok"] is False and out["error"]["code"] == ISSUE_EXT_NOT_DECIDABLE
    assert out["url"] == URL and card.questions == []


def test_handled_by_someone_else(monkeypatch: pytest.MonkeyPatch) -> None:
    _install(monkeypatch, {MODE_EXECUTE: {**DONE, "state": "already_handled"}})
    assert _invoke(APPROVE, SAFETY_OFF)["status"] == STATUS_HANDLED_BY_OTHER


def test_decide_external_is_let_through_the_unattended_gate() -> None:
    assert ACTION_DECIDE_EXTERNAL in ISSUE_UNATTENDED_ACTIONS


def test_description_mentions_decide_external_without_vendor_names() -> None:
    description = issue_tool.create_issue_tool().description.lower()
    assert "decide_external approves or rejects" in description
    for vendor in ("github", "feishu", "dingtalk", "linear", "gitlab", "lark"):
        assert vendor not in description, vendor
