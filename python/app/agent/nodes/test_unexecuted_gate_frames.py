"""网关 / 门禁拦下的调用端到端带 ``executed: false``（提交 3b）。

tool_node 真跑一遍（外部任务执行封顶 exec_cap、受任务约束会话的间接执行 indirect_exec_block、无人值守越档，
三种拦截各一条假桩）→ 补发的 ``unexecuted_tool_result`` → 流层 ``tool_result`` 帧：帧上 ``executed`` 为 False、
output 与写进历史的 ToolMessage 原文一致、底层工具没被调用；真正执行过的结果帧不带该字段。
事件 payload 不变（仍是 tool / call_id / output），「未执行」由流层按事件种类标在帧上。
"""

from __future__ import annotations

import asyncio
from typing import Any
from unittest.mock import patch

import pytest

from app.agent.constants import CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT
from app.agent.nodes import definition_reminder
from app.agent.nodes import tool_node as tool_node_module
from app.agent.nodes.tool_node import make_tool_node
from app.agent.services.project_instruction_preflight import ProjectInstructionPreflight
from app.agent.services.unattended_policy import (
    META_UNATTENDED,
    META_UNATTENDED_ALLOWED_TOOLS,
    META_UNATTENDED_PROFILE,
    UNATTENDED_BLOCKED_TEMPLATE,
    UNATTENDED_PROFILE_READ_ONLY,
)
from app.agent.services.wire_calls import normalize_call_for_execution
from app.api.agent import stream_routes
from app.api.agent.sse import SSE
from app.api.agent.test_stream_routes import _drain, _DummyGraph, _parse_frames, _quiet_logger
from app.api.agent.tool_result_frame import TOOL_RESULT_EXECUTED_FIELD
from app.primitives.messages import AIMessage, ToolMessage
from app.primitives.tools import StructuredTool

TERMINAL = "terminal"
WRITER = "file_create"
EXEC_CAP_TEXT = "ISSUE_EXEC_CAP_DENIED: 外部任务会话已到执行上限，未执行（假桩）"
INDIRECT_TEXT = "ISSUE_INDIRECT_EXEC_BLOCKED: 受任务约束的会话不能借工具间接执行（假桩）"
TERMINAL_CALL = {"id": "call-term", "name": TERMINAL, "args": {"action": "execute", "command": "npm test"}}
WRITER_CALL = {"id": "call-write", "name": WRITER, "args": {"path": "a.txt", "content": "x"}}


def _executed_name(call: dict) -> str:
    """tool_node 执行前的归一（旧工具名换新协议）之后的工具名：守门、未执行事件和帧都用它。"""
    return str(normalize_call_for_execution(call, {})["name"])


# 无人值守只读档：写工具没有人能审批，当场拒绝。要放进 state：tool_node 每次按 state 重写
# config metadata 里这三个键（键名与 state 字段同名），只放 metadata 会被盖成「非无人值守」。
UNATTENDED_READ_ONLY = {
    META_UNATTENDED: True,
    META_UNATTENDED_PROFILE: UNATTENDED_PROFILE_READ_ONLY,
    META_UNATTENDED_ALLOWED_TOOLS: [],
}
UNATTENDED_TEXT = UNATTENDED_BLOCKED_TEMPLATE.format(tool=_executed_name(WRITER_CALL))


def _stub(name: str, invoked: list[str]) -> StructuredTool:
    async def _run(**_kwargs: Any) -> str:
        invoked.append(name)
        return "ran"

    return StructuredTool.from_function(coroutine=_run, name=name, description="假桩")


async def _no_preflight(_calls, _state, _config) -> ProjectInstructionPreflight:
    return ProjectInstructionPreflight(False, [], {})


async def _run_gated(
    call: dict, *, exec_cap: str | None = None, indirect: str | None = None, state: dict | None = None
) -> tuple[list[str], list[ToolMessage], list[tuple[str, dict]]]:
    invoked: list[str] = []
    custom: list[tuple[str, dict]] = []

    async def capture(name, data, **_kwargs):  # noqa: ARG001
        custom.append((name, data))

    async def fake_exec_cap(_tool_name, _tool_input):
        return exec_cap

    async def fake_indirect(_tool_name, _tool_input):
        return indirect

    # 桩按归一后的名字登记：登记成旧名时归一后查不到工具，拦下它的就成了「未知工具」而不是被测的门。
    node = make_tool_node([_stub(_executed_name(call), invoked)])
    graph_state = {
        "messages": [AIMessage(content="", tool_calls=[call])],
        "tool_results": [],
        "chat_mode": "agent",
        "safety_confirmation_override": False,
        **(state or {}),
    }
    with (
        patch.object(tool_node_module, "dispatch", capture),
        patch.object(definition_reminder, "dispatch", capture),
        patch.object(tool_node_module, "preflight_project_instructions", _no_preflight),
        patch("app.agent.nodes.tool_execution.exec_cap_block", fake_exec_cap),
        patch("app.agent.nodes.tool_execution.indirect_exec_block", fake_indirect),
    ):
        update = await node(graph_state, {"metadata": {"thread_id": "t1"}})  # type: ignore[arg-type]
    messages = [m for m in update["messages"] if isinstance(m, ToolMessage)]
    return invoked, messages, custom


async def _frames(events: list[dict]) -> dict[str, dict]:
    with patch.object(stream_routes, "drain_agent_outputs", return_value=[]):
        raw = await _drain(
            stream_routes._react_event_stream(
                graph=_DummyGraph(events),
                initial_state={},
                config_dict={},
                cancel_event=asyncio.Event(),
                thread_id="thread",
                mention_users=None,
                user_message_preview="",
                log=_quiet_logger("test.unexecuted.gate"),
            )
        )
    return {frame["call_id"]: frame for frame in _parse_frames(raw) if frame["type"] == SSE.TOOL_RESULT}


def _custom_events(custom: list[tuple[str, dict]]) -> list[dict]:
    return [
        {"event": "on_custom_event", "name": name, "metadata": {}, "data": data}
        for name, data in custom
        if name == CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("call", "gate", "expected_text"),
    [
        (TERMINAL_CALL, {"exec_cap": EXEC_CAP_TEXT}, EXEC_CAP_TEXT),
        (TERMINAL_CALL, {"indirect": INDIRECT_TEXT}, INDIRECT_TEXT),
        (WRITER_CALL, {"state": UNATTENDED_READ_ONLY}, UNATTENDED_TEXT),
    ],
    ids=["exec_cap", "indirect_exec_block", "unattended"],
)
async def test_gated_call_reaches_the_frame_as_not_executed(call: dict, gate: dict, expected_text: str | None) -> None:
    invoked, messages, custom = await _run_gated(call, **gate)

    assert invoked == []
    announced = [data for name, data in custom if name == CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT]
    assert [data["call_id"] for data in announced] == [call["id"]]

    frame = (await _frames(_custom_events(custom)))[call["id"]]
    assert frame[TOOL_RESULT_EXECUTED_FIELD] is False
    # 帧里的 tool 是归一后的名字（file_create → text_file），与执行过的 tool_start / tool_result 同口径；
    # 前端按 call_id 配对调用段，卡片名取自调用段，不受影响。
    assert frame["tool"] == _executed_name(call)
    assert frame["output"] == str(messages[0].content)
    if expected_text is not None:
        assert expected_text in frame["output"]


@pytest.mark.asyncio
async def test_executed_results_carry_no_executed_field() -> None:
    frames = await _frames(
        [
            {
                "event": "on_tool_end",
                "name": WRITER,
                "metadata": {"tool_call_id": "call-ran"},
                "data": {"output": "ok"},
            },
            {
                "event": "on_tool_error",
                "name": WRITER,
                "metadata": {"tool_call_id": "call-err"},
                "data": {"error": "boom"},
            },
        ]
    )
    assert TOOL_RESULT_EXECUTED_FIELD not in frames["call-ran"]
    assert TOOL_RESULT_EXECUTED_FIELD not in frames["call-err"]


def test_frame_field_name_matches_the_frontend() -> None:
    # 锁死字面量，codegen 改名时这里报警（取值单一来源 src-tauri/src/ipc/constants/tool_result_frame.rs）。
    assert TOOL_RESULT_EXECUTED_FIELD == "executed"


@pytest.mark.asyncio
async def test_any_unexecuted_event_is_marked_on_the_frame() -> None:
    frames = await _frames(
        [
            {
                "event": "on_custom_event",
                "name": CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT,
                "metadata": {},
                "data": {"tool": WRITER, "call_id": "call-old", "output": "Error: 用户拒绝"},
            }
        ]
    )
    assert frames["call-old"][TOOL_RESULT_EXECUTED_FIELD] is False
