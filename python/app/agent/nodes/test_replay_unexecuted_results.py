"""被拦下的调用（预检 / 门禁）端到端回放一致性。

tool_node 写进历史的 ToolMessage → 未执行结果事件 → 结果帧 → 前端落库 → 下一轮 ``_build_messages``，
必须与轮内发给模型的消息逐条 sha256 相同；回执里的 ``< > &`` 与真规则块都不能被改写。
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from typing import Any
from unittest.mock import patch

import pytest

from app.agent.constants import CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT
from app.agent.nodes import definition_reminder
from app.agent.nodes import tool_node as tool_node_module
from app.agent.nodes.tool_node import make_tool_node
from app.agent.services.project_instruction_preflight import ProjectInstructionPreflight
from app.agent.services.project_instruction_rejections import refresh_rejections
from app.api.agent import stream_routes
from app.api.agent.contracts import HistoryItem
from app.api.agent.message_builder import _build_messages
from app.api.agent.sse import SSE
from app.api.agent.test_stream_routes import _drain, _DummyGraph, _parse_frames, _quiet_logger
from app.llm.proxy.serialization import _messages_to_dicts
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from app.primitives.tools import StructuredTool
from app.tools.delegate_constants import SUBAGENT_TOOL_NAME

READER = "pdf_read"
USER_TEXT = "读 README 第一行"
NEXT_USER_TEXT = "好的"
READER_OUTPUT = "1|# StablEdge <Desktop> & co"
RULES = "- 比较写 a < b && b > c\n- <tag/> 原样"
RAN = {"id": "call-ran", "name": READER, "args": {"path": "README.md"}}
GATED_PREFLIGHT = {"id": "call-pre", "name": READER, "args": {"path": "a/README.md"}}
GATED_SUBAGENT = {"id": "call-sub", "name": SUBAGENT_TOOL_NAME, "args": {"action": "run", "task": "x"}}
CALLS = [RAN, GATED_PREFLIGHT, GATED_SUBAGENT]


def _reader() -> StructuredTool:
    async def _run(path: str) -> str:  # noqa: ARG001
        return READER_OUTPUT

    return StructuredTool.from_function(coroutine=_run, name=READER, description="读文件")


async def _fake_preflight(calls, _state, _config) -> ProjectInstructionPreflight:
    gated = [call for call in calls if call["id"] == GATED_PREFLIGHT["id"]]
    return ProjectInstructionPreflight(bool(gated), refresh_rejections(gated, gated, [], RULES), {})


async def _run_node() -> tuple[dict[str, Any], list[tuple[str, dict]]]:
    events: list[tuple[str, dict]] = []

    async def capture(name, data, **_kwargs):  # noqa: ARG001
        events.append((name, data))

    node = make_tool_node([_reader()])
    state = {
        "messages": [AIMessage(content="", tool_calls=CALLS)],
        "tool_results": [],
        "chat_mode": "agent",
        "safety_confirmation_override": False,
    }
    with (
        patch.object(tool_node_module, "dispatch", capture),
        patch.object(definition_reminder, "dispatch", capture),
        patch.object(tool_node_module, "preflight_project_instructions", _fake_preflight),
        patch("app.agent.nodes.tool_execution.subagent_concurrency", return_value=0),
    ):
        update = await node(state, {"metadata": {"thread_id": "t1"}})  # type: ignore[arg-type]
    return update, events


def _graph_events(custom: list[tuple[str, dict]]) -> list[dict]:
    """执行过的调用走 on_tool_end；被拦下的走 tool_node 补发的未执行结果事件。"""
    events: list[dict] = [
        {
            "event": "on_tool_end",
            "name": READER,
            "metadata": {"tool_call_id": RAN["id"]},
            "data": {"output": READER_OUTPUT},
        }
    ]
    events += [
        {"event": "on_custom_event", "name": name, "metadata": {}, "data": data}
        for name, data in custom
        if name == CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT
    ]
    return events


async def _result_frames(custom: list[tuple[str, dict]]) -> dict[str, str]:
    with patch.object(stream_routes, "drain_agent_outputs", return_value=[]):
        raw = await _drain(
            stream_routes._react_event_stream(
                graph=_DummyGraph(_graph_events(custom)),
                initial_state={},
                config_dict={},
                cancel_event=asyncio.Event(),
                thread_id="thread",
                mention_users=None,
                user_message_preview="",
                log=_quiet_logger("test.replay.unexecuted"),
            )
        )
    return {frame["call_id"]: frame["output"] for frame in _parse_frames(raw) if frame["type"] == SSE.TOOL_RESULT}


def _sha(messages: list[dict]) -> list[str]:
    return [hashlib.sha256(json.dumps(m, ensure_ascii=False).encode()).hexdigest() for m in messages]


@pytest.mark.asyncio
async def test_preflight_and_gate_rejections_replay_byte_for_byte() -> None:
    update, custom = await _run_node()
    announced = {data["call_id"] for name, data in custom if name == CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT}
    assert announced == {GATED_PREFLIGHT["id"], GATED_SUBAGENT["id"]}

    outputs = await _result_frames(custom)
    tool_messages = [m for m in update["messages"] if isinstance(m, ToolMessage)]
    assert [m.tool_call_id for m in tool_messages] == [call["id"] for call in CALLS]
    assert "<refreshed_project_instructions>" in str(tool_messages[1].content)

    runtime: list[BaseMessage] = [HumanMessage(content=USER_TEXT), AIMessage(content="", tool_calls=CALLS)]
    runtime += update["messages"]
    history = [
        HistoryItem(type="human", role="user", content=USER_TEXT),
        HistoryItem(type="ai", role="assistant", content="", tool_calls=CALLS),
        *[
            HistoryItem(type="tool", role="tool", content=outputs[call["id"]], tool_call_id=call["id"])
            for call in CALLS
        ],
    ]
    expected = _messages_to_dicts(runtime)
    replayed = _messages_to_dicts(_build_messages(history, NEXT_USER_TEXT))[: len(expected)]
    assert _sha(replayed) == _sha(expected)
