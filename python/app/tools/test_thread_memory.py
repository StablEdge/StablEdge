"""会话级记忆（scope thread）：分流、免审批、kind 忽略、区块格式与错误映射。"""

from __future__ import annotations

import json
from unittest.mock import AsyncMock, patch

import pytest
from pydantic import ValidationError

from app.agent.services.file_approval import requires_agent_safety_confirmation
from app.agent.services.memory_write_protocol import is_memory_write, is_thread_memory_write
from app.agent.services.unattended_policy import UNATTENDED_PROFILE_READ_ONLY, is_tool_allowed_unattended
from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME
from app.tools.memory_constants import (
    MEMORY_EMPTY_MESSAGE,
    MEMORY_SCOPE_PROJECT,
    MEMORY_SCOPE_THREAD,
    THREAD_MEMORY_ID_PREFIX,
)
from app.tools.memory_inputs import MemoryInput
from app.tools.memory_tools import load_long_term_memory, memory
from app.tools.public_errors import public_tool_error
from app.tools.thread_memory import format_thread_memory, load_thread_memory

THREAD = "thread-tm"
ENTRY = {
    "id": f"{THREAD_MEMORY_ID_PREFIX}0123456789ab",
    "scope": MEMORY_SCOPE_THREAD,
    "text": "禁止 git stash",
    "revision": 1,
}
APPEND = {"action": "append", "scope": MEMORY_SCOPE_THREAD, "text": "禁止 git stash"}
UPDATE = {"action": "update", "memory_id": ENTRY["id"], "text": "改", "expected_revision": 1}
FORGET = {"action": "forget", "memory_id": ENTRY["id"], "expected_revision": 1}


def _config() -> dict:
    return {"configurable": {"thread_id": THREAD}}


def _proxy_patch():
    return patch("app.tools.thread_memory._proxy")


@pytest.mark.parametrize("args", [APPEND, UPDATE, FORGET])
def test_thread_writes_need_no_approval(args: dict) -> None:
    assert is_thread_memory_write("memory", args)
    assert not is_memory_write("memory", args)
    assert not requires_agent_safety_confirmation("memory", args, True)
    deferred = {"name": "memory", "arguments": args}
    assert is_thread_memory_write(CALL_DEFERRED_TOOL_NAME, deferred)
    assert not is_memory_write(CALL_DEFERRED_TOOL_NAME, deferred)


def test_thread_writes_run_unattended_on_every_profile() -> None:
    assert is_tool_allowed_unattended("memory", UNATTENDED_PROFILE_READ_ONLY, None, APPEND)
    long_term = {**APPEND, "scope": MEMORY_SCOPE_PROJECT, "kind": "deep"}
    assert not is_tool_allowed_unattended("memory", UNATTENDED_PROFILE_READ_ONLY, None, long_term)


@pytest.mark.parametrize(
    "args",
    [
        {**APPEND, "scope": MEMORY_SCOPE_PROJECT, "kind": "deep"},
        {**UPDATE, "memory_id": "mem-1"},
        {**FORGET, "memory_id": "0123abcd"},
    ],
)
def test_long_term_writes_still_need_approval(args: dict) -> None:
    assert is_memory_write("memory", args)
    assert not is_thread_memory_write("memory", args)
    assert requires_agent_safety_confirmation("memory", args, False)


def test_kind_is_optional_only_for_thread_scope() -> None:
    assert MemoryInput.model_validate(APPEND).root.kind is None
    with pytest.raises(ValidationError):
        MemoryInput.model_validate({**APPEND, "scope": MEMORY_SCOPE_PROJECT})


@pytest.mark.asyncio
async def test_append_routes_to_thread_and_ignores_kind_without_attestation() -> None:
    with _proxy_patch() as factory, patch("app.tools.memory_tools._proxy") as long_term:
        factory.return_value.thread_memory_append = AsyncMock(return_value={"success": True, "entry": ENTRY})
        result = await memory.ainvoke({**APPEND, "kind": "deep", "title": "忽略"}, config=_config())

    factory.return_value.thread_memory_append.assert_awaited_once_with(THREAD, APPEND["text"])
    long_term.assert_not_called()
    assert result.startswith(f"Memory saved to {MEMORY_SCOPE_THREAD} scope.")
    assert json.loads(result.split(" scope. ", 1)[1]) == ENTRY


@pytest.mark.asyncio
async def test_update_forget_and_get_route_by_id_prefix() -> None:
    with _proxy_patch() as factory:
        proxy = factory.return_value
        proxy.thread_memory_update = AsyncMock(return_value={**ENTRY, "text": "改", "revision": 2})
        proxy.thread_memory_forget = AsyncMock(return_value={"success": True, "entry": ENTRY})
        proxy.thread_memory_list = AsyncMock(return_value=[ENTRY])
        updated = await memory.ainvoke(UPDATE, config=_config())
        forgotten = await memory.ainvoke(FORGET, config=_config())
        got = await memory.ainvoke({"action": "get", "memory_id": ENTRY["id"]}, config=_config())
        found = await memory.ainvoke(
            {"action": "search", "scope": MEMORY_SCOPE_THREAD, "query": "STASH"}, config=_config()
        )
        missing = await memory.ainvoke(
            {"action": "search", "scope": MEMORY_SCOPE_THREAD, "query": "无"}, config=_config()
        )

    proxy.thread_memory_update.assert_awaited_once_with(THREAD, ENTRY["id"], "改", 1)
    proxy.thread_memory_forget.assert_awaited_once_with(THREAD, ENTRY["id"], 1)
    assert json.loads(updated)["revision"] == 2
    assert forgotten.startswith("Memory forgotten. ")
    assert json.loads(got) == ENTRY and json.loads(found) == [ENTRY]
    assert missing == MEMORY_EMPTY_MESSAGE


BUDGET_RAW = '{"error":"MEMORY_THREAD_BUDGET_EXCEEDED: entries 31/30, chars 120/2000"}'


@pytest.mark.asyncio
async def test_budget_error_is_public_with_usage_and_cleanup_candidates() -> None:
    long_entry = {**ENTRY, "id": "tm-aaaaaaaaaaaa", "text": "示例长条目" * 20, "revision": 4}
    with _proxy_patch() as factory:
        factory.return_value.thread_memory_append = AsyncMock(side_effect=RuntimeError(BUDGET_RAW))
        factory.return_value.thread_memory_list = AsyncMock(return_value=[ENTRY, long_entry])
        result = await memory.ainvoke(APPEND, config=_config())
    head, hint, detail = result.split("\n")
    # 首行与原来的公开错误逐字相同（错误码、用量、retryable=false）。
    assert head == public_tool_error("memory", RuntimeError(BUDGET_RAW))
    assert "entries 31/30, chars 120/2000" in head and "retryable=false" in head
    assert "forget" in hint and "update" in hint
    error = json.loads(detail)["error"]
    assert error["code"] == "MEMORY_THREAD_BUDGET_EXCEEDED" and error["retryable"] is False
    assert (error["entries"], error["max_entries"], error["max_chars"]) == (2, 30, 2000)
    assert error["chars"] == len(ENTRY["text"]) + len(long_entry["text"])
    # 候选按字数从长到短，带编号与修订号，可直接拿去 forget / update。
    assert [c["id"] for c in error["candidates"]] == [long_entry["id"], ENTRY["id"]]
    assert error["candidates"][0]["revision"] == 4
    assert len(error["candidates"][0]["preview"]) <= 40


@pytest.mark.asyncio
async def test_budget_error_on_update_also_lists_candidates() -> None:
    with _proxy_patch() as factory:
        factory.return_value.thread_memory_update = AsyncMock(side_effect=RuntimeError(BUDGET_RAW))
        factory.return_value.thread_memory_list = AsyncMock(return_value=[ENTRY])
        result = await memory.ainvoke(UPDATE, config=_config())
    assert result.startswith("Error: MEMORY_THREAD_BUDGET_EXCEEDED: ")
    assert json.loads(result.split("\n")[2])["error"]["candidates"][0]["id"] == ENTRY["id"]


@pytest.mark.asyncio
async def test_budget_error_without_list_keeps_public_error_and_hint() -> None:
    with _proxy_patch() as factory:
        factory.return_value.thread_memory_append = AsyncMock(side_effect=RuntimeError(BUDGET_RAW))
        factory.return_value.thread_memory_list = AsyncMock(side_effect=RuntimeError("down"))
        result = await memory.ainvoke(APPEND, config=_config())
    head, hint = result.split("\n")
    assert head == public_tool_error("memory", RuntimeError(BUDGET_RAW))
    assert "forget" in hint


def test_block_lists_every_entry_on_one_line() -> None:
    second = {**ENTRY, "id": "tm-ffffffffffff", "text": "截图\n保持 1920", "revision": 3}
    text = format_thread_memory([ENTRY, second])
    lines = text.splitlines()
    assert len(lines) == 3 and "2/30" in lines[0]
    assert lines[1:] == [f"- [{ENTRY['id']} r1] 禁止 git stash", "- [tm-ffffffffffff r3] 截图 保持 1920"]
    assert format_thread_memory([]) == ""


@pytest.mark.asyncio
async def test_load_failure_returns_none_and_long_term_views_ignore_thread_memory() -> None:
    with _proxy_patch() as factory:
        factory.return_value.thread_memory_list = AsyncMock(side_effect=RuntimeError("down"))
        assert await load_thread_memory(THREAD) is None

    with patch("app.tools.memory_tools._proxy") as factory:
        proxy = factory.return_value
        proxy.memory_read = AsyncMock(return_value={"deep": [{"text": "长期"}], "experience_total": 0})
        proxy.thread_memory_list = AsyncMock(side_effect=[[ENTRY], []])
        before = await load_long_term_memory(THREAD)
        after = await load_long_term_memory(THREAD)

    # 会话级记忆只进 head：长期记忆两种视图（system 快照段）写入前后逐字节相同。
    assert (before.full, before.deep) == (after.full, after.deep)
    assert before.thread == format_thread_memory([ENTRY]) and after.thread == ""
