"""`conversation(action="status")`：六种场景 + 批量 / 不可见 / 失败路径（需求 §四十七）。

宿主事实用 mock 代理给出；运行态走真实登记表（主流、后台等待、审批），不 mock 快照，
这样状态判定与 ``thread_runtime_snapshot`` 的归属规则一起被覆盖。
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
import pytest_asyncio

from app.agent.services import tool_permissions
from app.api.agent import cancel_state
from app.tools import ask_user_tool, delegate_cancel
from app.tools import delegate_background as bg
from app.tools.conversation_constants import CONVERSATION_STATUS_MAX_THREADS
from app.tools.conversation_status import normalize_thread_ids
from app.tools.conversation_tools import conversation

THREAD = "thread-status-tool"
OTHER = "thread-status-other"
STREAM = "stream-status-tool"
UPDATED_AT_MS = 1_790_000_000_000
UPDATED_AT_ISO = "2026-09-21T14:13:20.000+00:00"
#: 断网后错误条「复制详情」的结构化报告（键序与前端 `ERROR_REPORT_KEYS` 一致）；宿主原样存、原样回。
DISCONNECT_REPORT: dict[str, Any] = {
    "time": "2026-09-21T14:13:20.000Z",
    "app": "0.4.5",
    "platform": "windows",
    "thread": THREAD,
    "stream": STREAM,
    "model": "model-a",
    "code": "NETWORK_ERROR",
    "known": True,
    "message": "network disconnected",
    "retryable": True,
    "request_id": "req-1",
}


@pytest_asyncio.fixture(autouse=True)
async def _clean() -> AsyncIterator[None]:
    bg.reset_for_tests()
    ask_user_tool._pending.clear()
    tool_permissions.permission_manager._pending.clear()
    yield
    for task in list(delegate_cancel._running.values()):
        task.cancel()
    delegate_cancel._running.clear()
    bg.reset_for_tests()
    ask_user_tool._pending.clear()
    tool_permissions.permission_manager._pending.clear()


def _facts(thread_id: str = THREAD, **overrides: Any) -> dict[str, Any]:
    facts: dict[str, Any] = {
        "thread_id": thread_id,
        "visible": True,
        "workspace_uuid": "ws-1",
        "error": None,
        "interrupt": None,
        "last_activity_at_ms": UPDATED_AT_MS,
        "shells_busy": 0,
    }
    facts.update(overrides)
    return facts


async def _status(thread_id: str | list[str], *entries: dict[str, Any]) -> tuple[Any, AsyncMock]:
    with patch("app.tools.conversation_tools._proxy") as proxy_factory:
        host = AsyncMock(return_value={"threads": list(entries)})
        proxy_factory.return_value.conversation_status = host
        raw = await conversation.ainvoke({"action": "status", "thread_id": thread_id})
    try:
        return json.loads(raw), host
    except json.JSONDecodeError:
        return raw, host


def _only(result: dict[str, Any]) -> dict[str, Any]:
    assert len(result["threads"]) == 1
    return result["threads"][0]


def _job(worker_id: str, kind: str) -> bg.BackgroundJob:
    return bg.BackgroundJob(THREAD, worker_id, "researcher", "调研", STREAM, kind=kind, shell_id=f"t-{worker_id}")


@pytest.mark.asyncio
async def test_turn_running_is_active_and_running_interrupt_is_not_reported() -> None:
    event = await cancel_state._register_stream_cancel(THREAD, STREAM)
    running = {"assistant_turn_id": "a1", "reason": "app_exit", "at_ms": UPDATED_AT_MS, "running": True}
    try:
        result, host = await _status(THREAD, _facts(interrupt=running, shells_busy=2))
    finally:
        await cancel_state._unregister_stream_cancel(THREAD, event, STREAM)

    host.assert_awaited_once_with({"thread_ids": [THREAD]})
    item = _only(result)
    assert item["state"] == "active"
    assert item["reasons"] == {
        "turn_running": True,
        "subagents": 0,
        "terminals": 0,
        "ci_waits": 0,
        "waiting_user": {"ask_user": 0, "approval": 0},
        "shells_busy": 2,
    }
    assert "error" not in item and "interrupt" not in item
    assert item["last_activity_at"] == UPDATED_AT_ISO


@pytest.mark.asyncio
async def test_subagents_only_is_active() -> None:
    bg.register(_job("w-sub", bg.KIND_SUBAGENT))

    item = _only((await _status(THREAD, _facts()))[0])

    assert item["state"] == "active"
    assert item["reasons"]["turn_running"] is False
    assert item["reasons"]["subagents"] == 1
    assert item["reasons"]["terminals"] == 0


@pytest.mark.asyncio
async def test_background_terminal_only_is_active() -> None:
    bg.register(_job("w-term", bg.KIND_TERMINAL))

    item = _only((await _status(THREAD, _facts()))[0])

    assert item["state"] == "active"
    assert (item["reasons"]["subagents"], item["reasons"]["terminals"], item["reasons"]["ci_waits"]) == (0, 1, 0)


@pytest.mark.asyncio
async def test_idle_ignores_busy_shells_and_keeps_last_activity() -> None:
    item = _only((await _status(THREAD, _facts(shells_busy=3)))[0])

    assert item == {
        "thread_id": THREAD,
        "workspace_uuid": "ws-1",
        "state": "idle",
        "last_activity_at": UPDATED_AT_ISO,
    }


@pytest.mark.asyncio
async def test_waiting_for_user_approval_is_active_and_carries_leftover_error() -> None:
    manager = tool_permissions.permission_manager
    with patch.object(tool_permissions, "dispatch", new=AsyncMock()):
        task = asyncio.create_task(
            manager.request_approval(f"{THREAD}:shell:c1", "shell", {"command": "ls"}, config={"metadata": {}})
        )
        await asyncio.sleep(0)
        try:
            item = _only((await _status(THREAD, _facts(error=DISCONNECT_REPORT)))[0])
        finally:
            assert manager.submit_approval(f"{THREAD}:shell:c1", approved=False)
            await task

    assert item["state"] == "active"
    assert item["reasons"]["waiting_user"] == {"ask_user": 0, "approval": 1}
    assert item["error"] == DISCONNECT_REPORT


@pytest.mark.asyncio
async def test_disconnect_is_interrupted_with_copy_detail_report_verbatim() -> None:
    interrupt = {"assistant_turn_id": "a1", "reason": "network", "at_ms": UPDATED_AT_MS, "running": False}

    item = _only((await _status(THREAD, _facts(error=DISCONNECT_REPORT, interrupt=interrupt)))[0])

    assert item["state"] == "interrupted"
    assert item["error"] == DISCONNECT_REPORT
    assert list(item["error"]) == list(DISCONNECT_REPORT), "字段与顺序都与复制详情一致"
    assert item["interrupt"] == {"reason": "network", "at": UPDATED_AT_ISO}
    assert "reasons" not in item


@pytest.mark.asyncio
async def test_app_exit_without_notice_is_interrupted_with_null_error() -> None:
    stale = {"assistant_turn_id": "a1", "reason": "", "at_ms": 0, "running": True}

    item = _only((await _status(THREAD, _facts(interrupt=stale, last_activity_at_ms=None)))[0])

    assert item["state"] == "interrupted"
    assert item["error"] is None
    assert item["interrupt"] == {"reason": "app_exit", "at": None}
    assert item["last_activity_at"] is None


@pytest.mark.asyncio
async def test_batch_keeps_order_and_reports_not_visible_per_item() -> None:
    hidden = {"thread_id": OTHER, "visible": False, "code": "CONVERSATION_NOT_VISIBLE"}

    result, host = await _status([f" {THREAD} ", OTHER, THREAD], _facts(), hidden)

    host.assert_awaited_once_with({"thread_ids": [THREAD, OTHER]})
    assert [item["thread_id"] for item in result["threads"]] == [THREAD, OTHER]
    assert result["threads"][0]["state"] == "idle"
    assert result["threads"][1] == {"thread_id": OTHER, "code": "CONVERSATION_NOT_VISIBLE"}


@pytest.mark.asyncio
async def test_invalid_input_and_host_failure_return_tool_errors() -> None:
    empty, host = await _status(["", "  "])
    assert empty == "conversation_status failed: thread_id is required"
    host.assert_not_awaited()

    too_many = [f"t{index}" for index in range(CONVERSATION_STATUS_MAX_THREADS + 1)]
    assert (await _status(too_many))[0].startswith("conversation_status failed: at most")

    with patch("app.tools.conversation_tools._proxy") as proxy_factory:
        proxy_factory.return_value.conversation_status = AsyncMock(side_effect=RuntimeError("RECALL_SCOPE_DENIED"))
        raw = await conversation.ainvoke({"action": "status", "thread_id": THREAD})
    assert raw == "conversation_status failed: RECALL_SCOPE_DENIED"


def test_normalize_thread_ids_dedupes_in_order() -> None:
    assert normalize_thread_ids(" a ") == ["a"]
    assert normalize_thread_ids(["b", "a", "b", ""]) == ["b", "a"]
