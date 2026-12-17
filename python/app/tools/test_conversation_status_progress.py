"""`conversation(action="status")` 0.4.6 扩展：todo（内存优先、宿主兜底）、last_reply、waiting_on 明细。

宿主事实用 mock 代理给出；提问卡、确认卡、后台登记与清单快路径走真实登记表。
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest

from app.agent.services import thread_todo_cache, tool_permissions
from app.agent.services.approval_pending import PendingApproval
from app.agent.services.thread_waiting_on import ASK_USER_SUMMARY_CHARS
from app.runtime.context import current_thread_id
from app.tools import ask_user_pending
from app.tools import delegate_background as bg
from app.tools.conversation_tools import conversation

THREAD = "thread-status-progress"
STREAM = "stream-status-progress"
AT_MS = 1_790_000_000_000
AT_ISO = "2026-09-21T14:13:20.000+00:00"
#: 比内存里记下的时间（测试时的现在）更晚、但仍在 Windows ``fromtimestamp`` 范围内的宿主时间（2100-01-01）。
FUTURE_MS = 4_102_444_800_000
FUTURE_ISO = "2100-01-01T00:00:00.000+00:00"
#: 超出平台时间范围的毫秒值：Windows 上 ``fromtimestamp`` 报 ``[Errno 22]``，别处报 ``OverflowError`` / ``ValueError``。
OUT_OF_RANGE_MS = 2**62
HOST_TODO = {"index": 1, "total": 2, "done": 0, "current": "库里的项", "status": "pending", "at_ms": AT_MS}
LAST_REPLY = {"summary": "…结论", "kind": "final", "segment_id": "a1", "index": 4, "at_ms": AT_MS}
PEER = {"message_id": "pm_1", "to_thread_id": "thread-b", "to_title": "B", "sent_at_ms": AT_MS, "delivered": True}


@pytest.fixture(autouse=True)
def _clean() -> Iterator[None]:
    bg.reset_for_tests()
    ask_user_pending.PENDING.clear()
    tool_permissions.permission_manager._pending.clear()
    thread_todo_cache.clear()
    yield
    bg.reset_for_tests()
    ask_user_pending.PENDING.clear()
    tool_permissions.permission_manager._pending.clear()
    thread_todo_cache.clear()


def _facts(**extra: Any) -> dict[str, Any]:
    facts: dict[str, Any] = {
        "thread_id": THREAD,
        "visible": True,
        "workspace_uuid": "ws-1",
        "error": None,
        "interrupt": None,
        "last_activity_at_ms": AT_MS,
        "shells_busy": 0,
    }
    facts.update(extra)
    return facts


async def _item(facts: dict[str, Any]) -> dict[str, Any]:
    with patch("app.tools.conversation_tools._proxy") as proxy_factory:
        proxy_factory.return_value.conversation_status = AsyncMock(return_value={"threads": [facts]})
        raw = await conversation.ainvoke({"action": "status", "thread_id": THREAD})
    (item,) = json.loads(raw)["threads"]
    return item


@pytest.mark.asyncio
async def test_host_todo_last_reply_and_peer_replies_are_passed_with_iso_times() -> None:
    item = await _item(_facts(todo=HOST_TODO, last_reply=LAST_REPLY, peer_replies=[PEER]))

    assert item["state"] == "idle", "未收到回复的消息只作参考，不让对话算 active"
    assert item["todo"] == {"index": 1, "total": 2, "done": 0, "current": "库里的项", "status": "pending", "at": AT_ISO}
    assert item["last_reply"] == {"summary": "…结论", "kind": "final", "segment_id": "a1", "index": 4, "at": AT_ISO}
    assert item["waiting_on"] == {
        "peer_replies": [
            {"message_id": "pm_1", "to_thread_id": "thread-b", "to_title": "B", "delivered": True, "sent_at": AT_ISO}
        ]
    }


@pytest.mark.asyncio
async def test_memory_todo_wins_unless_host_is_newer() -> None:
    token = current_thread_id.set(THREAD)
    try:
        assert thread_todo_cache.remember({}, [{"content": "内存里的项", "status": "in_progress"}])
    finally:
        current_thread_id.reset(token)

    assert (await _item(_facts(todo=HOST_TODO)))["todo"]["current"] == "内存里的项"
    newer = (await _item(_facts(todo={**HOST_TODO, "at_ms": FUTURE_MS})))["todo"]
    assert (newer["current"], newer["at"]) == ("库里的项", FUTURE_ISO)


@pytest.mark.asyncio
async def test_out_of_range_host_time_drops_the_time_not_the_status() -> None:
    item = await _item(_facts(last_reply={**LAST_REPLY, "at_ms": OUT_OF_RANGE_MS}))

    assert item["state"] == "idle"
    assert "at" not in item["last_reply"]
    assert item["last_reply"]["summary"] == "…结论"


@pytest.mark.asyncio
async def test_waiting_on_lists_cards_subagents_and_background_waits() -> None:
    question = "要" * (ASK_USER_SUMMARY_CHARS + 10)
    ask_user_pending.PENDING["q1"] = ask_user_pending.PendingQuestion(
        questions=[{"id": "q1", "question": question}], thread_id=THREAD, created_at=AT_MS / 1000
    )
    tool_permissions.permission_manager._pending["c1"] = PendingApproval(
        owner_thread_id=THREAD, tool_name="terminal", tool_input={"action_name": "跑脚本"}, created_at=AT_MS / 1000
    )
    sub = bg.BackgroundJob(THREAD, "w-sub", "researcher", "调研", STREAM, kind=bg.KIND_SUBAGENT, shell_id="t-sub")
    term = bg.BackgroundJob(THREAD, "w-term", "terminal", "构建", STREAM, kind=bg.KIND_TERMINAL, shell_id="sh-1")
    bg.register(sub)
    bg.register(term)

    item = await _item(_facts())

    assert item["state"] == "active"
    waiting = item["waiting_on"]
    assert waiting["ask_user"] == [{"summary": "要" * ASK_USER_SUMMARY_CHARS, "since": AT_ISO}]
    assert waiting["approval"] == [{"tool": "terminal", "since": AT_ISO, "summary": "跑脚本"}]
    (subagent,) = waiting["subagents"]
    assert (subagent["worker_id"], subagent["name"], subagent["title"]) == ("w-sub", "researcher", "调研")
    (background,) = waiting["background"]
    assert (background["kind"], background["target"]) == (bg.KIND_TERMINAL, "sh-1")
    assert "peer_replies" not in waiting


@pytest.mark.asyncio
async def test_not_visible_and_bare_threads_carry_no_extras() -> None:
    hidden = await _item({"thread_id": THREAD, "visible": False, "code": "CONVERSATION_NOT_VISIBLE"})
    assert hidden == {"thread_id": THREAD, "code": "CONVERSATION_NOT_VISIBLE"}

    bare = await _item(_facts(peer_replies=[]))
    assert not {"todo", "last_reply", "waiting_on"} & set(bare)
