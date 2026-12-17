"""``issue create assignee=colleague``（同事三线接口 §2.1、§3.2）：

- 不进待接受、不打宿主，出 ``task_dispatch_confirm`` 卡；没有在场用户时不出卡；
- 参数不对（没标题、同事数不对、和 sync_to / 对话负责人 / Agent 验收混用）时不出卡；
- 卡片作答：全部派出 / 部分派出 / 取消 / 超时如实回给模型，回执逐人列出。
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest

from app.agent.services.unattended_policy import META_UNATTENDED
from app.runtime.context import current_thread_id
from app.tools import ask_user_tool, card_mirror_summary, issue_tool
from app.tools.issue_dispatch_card import clean_colleagues, mirror_summary, parse_receipts
from app.tools.issue_dispatch_constants import (
    CARD_TASK_DISPATCH_KEY,
    COLLEAGUES_MAX,
    INPUT_KIND_TASK_DISPATCH_CONFIRM,
    TASK_DISPATCH_CANCELLED,
    TASK_DISPATCH_MARKERS,
    TASK_DISPATCHED,
)
from app.tools.issue_inbox_constants import ISSUE_ACTION_ARGUMENT_INVALID, ISSUE_ACTION_NEEDS_CONFIRMATION

THREAD = "thread-a"
CHEN = {"user_uuid": "u-chen", "name": "陈思远"}
LI = {"name": "李雷"}
DUE_AT = 1_795_100_000_000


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
def host_calls(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []

    async def _fake(thread_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        calls.append(payload)
        return {}

    monkeypatch.setattr(issue_tool, "call_issue", _fake)
    return calls


def _install_card(monkeypatch: pytest.MonkeyPatch, marker: str | None, receipt: str = "") -> _Card:
    fake = _Card(marker, receipt)
    monkeypatch.setattr(ask_user_tool, "dispatch_and_wait", fake)
    return fake


def _invoke(args: dict[str, Any], metadata: dict[str, Any] | None = None) -> dict[str, Any]:
    token = current_thread_id.set(THREAD)
    try:
        tool = issue_tool.create_issue_tool()
        base = {"action": "create", "title": "整理发版清单", "assignee": "colleague"}
        return json.loads(asyncio.run(tool.ainvoke({**base, **args}, config={"metadata": metadata or {}})))
    finally:
        current_thread_id.reset(token)


def _receipt(*rows: dict[str, str]) -> str:
    return json.dumps(list(rows), ensure_ascii=False)


def test_card_kind_only_accepts_markers_and_is_mirrored() -> None:
    assert ask_user_tool._ACK_ONLY_MARKERS[INPUT_KIND_TASK_DISPATCH_CONFIRM] == TASK_DISPATCH_MARKERS
    question = {
        "input_kind": INPUT_KIND_TASK_DISPATCH_CONFIRM,
        CARD_TASK_DISPATCH_KEY: {"colleagues": [CHEN, LI], "title": "整理发版清单", "description": "不进摘要"},
    }
    spec = card_mirror_summary.card_spec([question])
    assert spec is not None and spec.summary == "陈思远、李雷 · 整理发版清单"
    assert card_mirror_summary.card_settlement(spec, None)[0] is None
    assert mirror_summary({"input_kind": "text"}) == ""


def test_card_carries_colleagues_and_fields_without_touching_host(monkeypatch, host_calls) -> None:
    card = _install_card(monkeypatch, TASK_DISPATCHED, _receipt({**CHEN, "issue_id": "iss-1", "result": "dispatched"}))
    result = _invoke({"colleagues": [CHEN, LI], "description": "d", "due_at": DUE_AT, "priority": 2})
    question = card.cards[0][0]
    spec = question[CARD_TASK_DISPATCH_KEY]
    assert question["input_kind"] == INPUT_KIND_TASK_DISPATCH_CONFIRM
    assert spec["colleagues"] == [CHEN, {"user_uuid": "", "name": "李雷"}]
    assert spec["thread_id"] == THREAD and spec["due_at"] == DUE_AT and spec["priority"] == 2
    assert host_calls == []
    assert result["status"] == "dispatched"
    assert result["receipts"] == [{"name": "陈思远", "result": "dispatched", "issue_id": "iss-1"}]


def test_partial_dispatch_reports_failed_colleague(monkeypatch, host_calls) -> None:
    receipt = _receipt(
        {"name": "陈思远", "issue_id": "iss-1", "result": "dispatched"},
        {"name": "李雷", "issue_id": "iss-2", "result": "failed", "code": "SHARE_RECIPIENT_LEFT"},
    )
    _install_card(monkeypatch, TASK_DISPATCHED, receipt)
    result = _invoke({"colleagues": [CHEN, LI]})
    assert result["status"] == "partial"
    assert result["receipts"][1] == {
        "name": "李雷",
        "result": "failed",
        "issue_id": "iss-2",
        "code": "SHARE_RECIPIENT_LEFT",
    }


def test_nobody_dispatched_is_reported_as_failed(monkeypatch, host_calls) -> None:
    _install_card(monkeypatch, TASK_DISPATCHED, _receipt({"name": "陈思远", "result": "failed", "code": "X"}))
    result = _invoke({"colleagues": [CHEN]})
    assert result["status"] == "failed" and result["receipts"][0]["code"] == "X"


@pytest.mark.parametrize(
    ("marker", "status"),
    [(TASK_DISPATCH_CANCELLED, "cancelled"), (None, "timeout"), ("free text", "cancelled")],
)
def test_cancel_and_timeout_are_reported(monkeypatch, host_calls, marker, status) -> None:
    _install_card(monkeypatch, marker)
    result = _invoke({"colleagues": [CHEN]})
    assert result["ok"] is True and result["status"] == status and "receipts" not in result


@pytest.mark.parametrize(
    "metadata",
    [{META_UNATTENDED: True}, {"surface": "remote"}, {"task_builder": True}],
    ids=["unattended", "remote-channel", "task-canvas"],
)
def test_no_present_user_refuses_without_card(monkeypatch, host_calls, metadata) -> None:
    card = _install_card(monkeypatch, TASK_DISPATCHED)
    result = _invoke({"colleagues": [CHEN]}, metadata)
    assert result["error"]["code"] == ISSUE_ACTION_NEEDS_CONFIRMATION
    assert card.cards == [] and host_calls == []


@pytest.mark.parametrize(
    ("args", "fragment"),
    [
        ({"colleagues": [CHEN], "title": " "}, "title"),
        ({}, "colleagues"),
        ({"colleagues": [{"name": f"同事{i}"} for i in range(COLLEAGUES_MAX + 1)]}, "colleagues"),
        ({"colleagues": [{"user_uuid": "u-x"}]}, "name"),
        ({"colleagues": [CHEN], "sync_to": "builtin"}, "sync_to"),
        ({"colleagues": [CHEN], "assignee_thread_id": "thread-b"}, "assignee_thread_id"),
        ({"colleagues": [CHEN], "reviewer": "agent", "reviewer_thread_id": "thread-b"}, "reviewer"),
    ],
)
def test_bad_arguments_never_show_a_card(monkeypatch, host_calls, args, fragment) -> None:
    card = _install_card(monkeypatch, TASK_DISPATCHED)
    result = _invoke(args)
    assert result["error"]["code"] == ISSUE_ACTION_ARGUMENT_INVALID and fragment in result["error"]["message"]
    assert card.cards == [] and host_calls == []


def test_clean_colleagues_dedupes_and_drops_overlong_uuid() -> None:
    raw = [CHEN, {"user_uuid": "u-chen", "name": "别名"}, {"name": " 李雷 "}, {"name": "李雷"}, {"user_uuid": "x" * 99}]
    assert clean_colleagues(raw) == [CHEN, {"user_uuid": "", "name": "李雷"}]


def test_receipts_ignore_garbage_and_unknown_results() -> None:
    assert parse_receipts("not json") == []
    assert parse_receipts(_receipt({"name": "A", "result": "weird"})) == [{"name": "A", "result": "failed"}]


def test_other_assignees_still_go_to_the_inbox(monkeypatch, host_calls) -> None:
    card = _install_card(monkeypatch, TASK_DISPATCHED)
    token = current_thread_id.set(THREAD)
    try:
        asyncio.run(issue_tool.create_issue_tool().ainvoke({"action": "create", "title": "t", "assignee": "self"}))
    finally:
        current_thread_id.reset(token)
    assert card.cards == [] and host_calls[0]["assignee"] == "self"
