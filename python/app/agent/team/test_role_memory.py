"""角色记忆：按角色取 id、普通对话不可用、每轮一份快照。"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from app.agent.team import role_memory
from app.agent.team.constants import ROLE_MEMORY_TOOL_NAME
from app.agent.team.policy import filter_team_tools, team_tool_block
from app.primitives.messages import AIMessage, HumanMessage
from app.runtime.context import current_thread_id

TEAM = {"members": [{"id": "m1"}], "lead": {"id": "lead-1", "name": "组长"}}


@pytest.fixture
def calls(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str, dict]]:
    seen: list[tuple[str, str, dict]] = []

    async def _fake(thread_id: str, role_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        seen.append((thread_id, role_id, dict(payload)))
        entry = {"id": "e1", "revision": 1, "text": "客户偏好蓝色", "tags": ["品牌"]}
        return {"entries": [entry]} if payload["action"] in ("list", "search") else {"entry": entry}

    monkeypatch.setattr(role_memory, "call_role_memory", _fake)
    role_memory._snapshots.clear()
    return seen


def _invoke(tool, args: dict, metadata: dict | None = None, thread: str = "office-1") -> str:
    token = current_thread_id.set(thread)
    try:
        return asyncio.run(tool.ainvoke(args, config={"metadata": metadata or {}}))
    finally:
        current_thread_id.reset(token)


def test_lead_tool_uses_lead_role_and_member_tool_its_own(calls) -> None:
    lead_out = _invoke(role_memory.create_role_memory_tool(), {"action": "read"}, {"team": TEAM})
    _invoke(role_memory.create_role_memory_tool("m1"), {"action": "append", "text": "记一条"})
    assert lead_out == "- [e1 · v1] 客户偏好蓝色  #品牌"
    assert calls[0] == ("office-1", "lead-1", {"action": "list"})
    assert calls[1] == ("office-1", "m1", {"action": "append", "text": "记一条", "tags": []})


def test_outside_office_and_missing_revision_are_refused(calls) -> None:
    assert "办公室" in _invoke(role_memory.create_role_memory_tool(), {"action": "read"}, {})
    out = _invoke(role_memory.create_role_memory_tool("m1"), {"action": "forget", "memory_id": "e1"})
    assert "expected_revision" in out
    assert calls == []


def test_ordinary_turns_never_see_role_memory() -> None:
    tool = role_memory.create_role_memory_tool()
    assert filter_team_tools([tool], {}) == []
    assert [t.name for t in filter_team_tools([tool], {"team": {**TEAM, "lead": {**TEAM["lead"], "tools": []}}})] == [
        ROLE_MEMORY_TOOL_NAME
    ]
    assert team_tool_block(ROLE_MEMORY_TOOL_NAME, {}, {}) is not None


def test_prompt_block_is_one_snapshot_per_turn(calls) -> None:
    state = {"subagent_label": "team:m1", "parent_thread_id": "office-1", "messages": [HumanMessage("任务")]}
    first = asyncio.run(role_memory.role_memory_block(state))
    state["messages"].append(AIMessage("在做"))
    again = asyncio.run(role_memory.role_memory_block(state))
    assert first == again
    assert "客户偏好蓝色" in first
    assert len(calls) == 1
    state["messages"].append(HumanMessage("下一个任务"))
    asyncio.run(role_memory.role_memory_block(state))
    assert len(calls) == 2


def test_prompt_block_reads_member_scope_when_state_lost_the_label(calls) -> None:
    from app.agent.team.member_scope import member_scope

    with member_scope("team:m1", "office-1"):
        block = asyncio.run(role_memory.role_memory_block({"messages": [HumanMessage("任务")]}))
    assert "客户偏好蓝色" in block


def test_member_scope_left_over_does_not_reach_another_threads_prompt(calls) -> None:
    from app.agent.team.member_scope import member_scope

    token = current_thread_id.set("normal-thread")
    try:
        with member_scope("team:m1", "office-1"):
            block = asyncio.run(role_memory.role_memory_block({"messages": [HumanMessage("任务")]}))
            tools = filter_team_tools([role_memory.create_role_memory_tool("m1")], {})
    finally:
        current_thread_id.reset(token)
    assert block == ""
    assert tools == []
    assert calls == []


def test_prompt_block_skips_non_team_state(calls) -> None:
    assert asyncio.run(role_memory.role_memory_block({"subagent_label": "researcher"})) == ""
    assert calls == []
