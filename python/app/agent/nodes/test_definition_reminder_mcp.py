"""轮内 MCP 索引变化写成 reminder（W2 即时生效）：设置页启停 / 删除 / 新增服务器后，
下一批工具结果末尾告诉模型；没变化、宿主不可用或没有对话 id 时一律不写。"""

from __future__ import annotations

from typing import Any
from unittest.mock import patch

import pytest

from app.agent.nodes import definition_reminder
from app.agent.nodes import tool_node as tool_node_module
from app.agent.nodes.tool_node import make_tool_node
from app.agent.prompts.definition import HEAD_VALUES_STATE_KEY, render_reminder, value_fingerprint
from app.agent.prompts.definition_keys import HEAD_MCP, HEAD_SKILLS
from app.agent.prompts.definition_providers import skills_value
from app.agent.services import mcp_adapter
from app.mcp.constants import ROUTE_MCP_INDEX
from app.mcp.gateway import McpGateway
from app.mcp.index_prompt import server_index_text
from app.primitives.messages import AIMessage
from app.primitives.tools import StructuredTool
from app.runtime.context import current_thread_id
from app.skills.registry import SkillMetadata, SkillRegistry

THREAD = "t1"
FS = {"name": "fs", "description": "文件"}
WEB = {"name": "web", "description": "网页"}
SCOPE_SEEN = {"scope": "sha256:x"}
EVENT = "tool_result_reminder"


def _host(*servers: dict[str, str]) -> McpGateway:
    async def _post(route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG001
        assert route == ROUTE_MCP_INDEX
        return {"servers": list(servers), "catalog_version": 1}

    return McpGateway(post=_post)


def _registry() -> SkillRegistry:
    registry = SkillRegistry()
    registry.register(SkillMetadata(name="docx", description="Word 文档", paths=["**/*.docx"]))
    return registry


def _reader() -> StructuredTool:
    async def _run(path: str) -> str:
        return "内容"

    return StructuredTool.from_function(coroutine=_run, name="pdf_read", description="读文件")


def _call(call_id: str, path: str) -> dict:
    return {"id": call_id, "name": "pdf_read", "args": {"path": path}}


@pytest.fixture(autouse=True)
def _thread() -> Any:
    token = current_thread_id.set(THREAD)
    yield
    current_thread_id.reset(token)
    mcp_adapter.set_gateway_for_tests(None)


async def _run(
    calls: list[dict], gateway: McpGateway, *, registry: SkillRegistry | None = None, **state: Any
) -> tuple[dict[str, Any], list[dict]]:
    events: list[tuple[str, dict]] = []

    async def capture(name, data, **_kwargs):  # noqa: ARG001
        events.append((name, data))

    mcp_adapter.set_gateway_for_tests(gateway)
    node = make_tool_node([_reader()], skill_registry=registry)
    full_state = {
        "messages": [AIMessage(content="", tool_calls=calls)],
        "tool_results": [],
        "chat_mode": "agent",
        "active_skills": [],
        "safety_confirmation_override": False,
        **state,
    }
    with (
        patch.object(tool_node_module, "dispatch", capture),
        patch.object(definition_reminder, "dispatch", capture),
    ):
        update = await node(full_state, {"metadata": {"thread_id": THREAD}})  # type: ignore[arg-type]
    return update, [payload for name, payload in events if name == EVENT]


def _seen_with(value: str) -> dict[str, str]:
    return {**SCOPE_SEEN, HEAD_MCP: value_fingerprint(value)}


@pytest.mark.asyncio
async def test_server_enabled_mid_turn_reminds_on_the_first_result() -> None:
    before = server_index_text([FS])
    after = server_index_text([FS, WEB])
    update, frames = await _run(
        [_call("c1", "a.txt"), _call("c2", "b.txt")],
        _host(FS, WEB),
        definition_seen=_seen_with(before),
        **{HEAD_VALUES_STATE_KEY: {HEAD_MCP: before, "scope": "范围"}},
    )
    reminder = render_reminder({HEAD_MCP: after})
    first, second = update["messages"]
    assert first.content == f"内容\n\n{reminder}"
    assert second.content == "内容"
    assert update["definition_seen"] == _seen_with(after)
    assert update[HEAD_VALUES_STATE_KEY] == {HEAD_MCP: after, "scope": "范围"}
    assert frames == [
        {
            "call_id": "c1",
            "tool": "pdf_read",
            "reminder": reminder,
            "definition_state": {"v": 1, "keys": {HEAD_MCP: value_fingerprint(after)}},
        }
    ]


@pytest.mark.asyncio
async def test_unchanged_index_writes_nothing() -> None:
    value = server_index_text([FS])
    update, frames = await _run([_call("c1", "a.txt")], _host(FS), definition_seen=_seen_with(value))
    assert update["messages"][0].content == "内容"
    assert "definition_seen" not in update
    assert HEAD_VALUES_STATE_KEY not in update
    assert frames == []


@pytest.mark.asyncio
async def test_last_server_removed_writes_a_clear() -> None:
    before = server_index_text([FS])
    update, frames = await _run(
        [_call("c1", "a.txt")],
        _host(),
        definition_seen=_seen_with(before),
        **{HEAD_VALUES_STATE_KEY: {HEAD_MCP: before}},
    )
    reminder = render_reminder({HEAD_MCP: None})
    assert update["messages"][0].content == f"内容\n\n{reminder}"
    assert HEAD_MCP not in update["definition_seen"]
    assert update[HEAD_VALUES_STATE_KEY] == {}
    assert [frame["reminder"] for frame in frames] == [reminder]


@pytest.mark.asyncio
async def test_first_server_added_mid_turn_appears_without_a_turn_start_value() -> None:
    update, frames = await _run([_call("c1", "a.txt")], _host(FS), definition_seen=dict(SCOPE_SEEN))
    reminder = render_reminder({HEAD_MCP: server_index_text([FS])})
    assert update["messages"][0].content == f"内容\n\n{reminder}"
    assert len(frames) == 1


@pytest.mark.asyncio
async def test_skill_and_mcp_changes_share_one_reminder_on_the_skill_trigger() -> None:
    before = server_index_text([FS])
    after = server_index_text([WEB])
    update, frames = await _run(
        [_call("c1", "a.txt"), _call("c2", "report.docx")],
        _host(WEB),
        registry=_registry(),
        definition_seen=_seen_with(before),
    )
    reminder = render_reminder({HEAD_SKILLS: skills_value(["docx"], []), HEAD_MCP: after})
    first, second = update["messages"]
    assert first.content == "内容"
    assert second.content == f"内容\n\n{reminder}"
    assert [frame["call_id"] for frame in frames] == ["c2"]


@pytest.mark.asyncio
async def test_host_unavailable_or_outside_the_pipeline_writes_nothing() -> None:
    value = server_index_text([FS])
    offline, frames = await _run(
        [_call("c1", "a.txt")], McpGateway("http://127.0.0.1:0"), definition_seen=_seen_with(value)
    )
    assert offline["messages"][0].content == "内容"
    assert frames == []

    legacy, frames = await _run([_call("c1", "a.txt")], _host(WEB))
    assert legacy["messages"][0].content == "内容"
    assert frames == []


@pytest.mark.asyncio
async def test_without_a_thread_id_the_in_turn_key_is_not_computed() -> None:
    value = server_index_text([FS])
    token = current_thread_id.set("")
    try:
        update, frames = await _run([_call("c1", "a.txt")], _host(), definition_seen=_seen_with(value))
    finally:
        current_thread_id.reset(token)
    assert update["messages"][0].content == "内容"
    assert frames == []
