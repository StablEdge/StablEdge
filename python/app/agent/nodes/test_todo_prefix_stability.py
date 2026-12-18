"""普通清单：同一模型、模式和权限下，真实压缩只能换历史，不能把工具定义搬到 system。"""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest

from app.agent.nodes.definition_reissue import CONTEXT_RESET_TEXT
from app.agent.prompts.definition import (
    DEFINITION_PROTOCOL,
    HEAD_TAG,
    HEAD_VALUES_STATE_KEY,
    SEEN_STATE_KEY,
    compose_message,
)
from app.agent.prompts.definition_keys import HEAD_TODOS
from app.agent.prompts.workspace_head import LITE_TODO_REMINDER, lite_todos_head
from app.agent.runtime.testing.builders import scenario
from app.agent.runtime.testing.parity import record
from app.agent.runtime.testing.scripted_dab import DabTurn, reply
from app.agent.runtime.testing.states import turn_state
from app.agent.runtime.testing.tools import READER_TOOL, echo_tool
from app.llm.core.request import messages_body
from app.primitives.messages import AIMessage, HumanMessage
from app.tools.todo_tool import TODO_TOOL_NAME, todo_write

_STEP = "核对标记 A73"
_WINDOW = 4000
_LONG = "history " * 600
_SUMMARY = "<handoff_state>正在核对</handoff_state>"


@pytest.mark.asyncio
async def test_lite_receipt_reports_progress_without_repeating_head_instructions() -> None:
    with patch("app.tools.todo_tool.dispatch", new=AsyncMock()):
        result = await todo_write.ainvoke({"todos": [{"content": _STEP, "status": "pending"}]}, config={})
        assert result == f"Todo list updated (1 items). <todos(1/1):{_STEP}>"
        assert LITE_TODO_REMINDER not in result


def _state(thread_id: str, *, compact: bool, active: bool) -> dict[str, Any]:
    head = {HEAD_TODOS: lite_todos_head([(_STEP, "in_progress")])} if active else {}
    text = compose_message(head=head, body="继续")
    history = []
    if compact:
        for i in range(2):
            history.extend([HumanMessage(content=_LONG, id=f"h-{i}"), AIMessage(content=_LONG, id=f"a-{i}")])
    return turn_state(
        text,
        thread_id=thread_id,
        messages=[*history, HumanMessage(content=text, id="current")],
        request={"surface": "remote"},
        **{SEEN_STATE_KEY: {}, HEAD_VALUES_STATE_KEY: head},
    )


async def _capture(*, compact: bool, active: bool) -> dict[str, Any]:
    script = [DabTurn(reply(_SUMMARY))] if compact else []
    script.append(DabTurn(reply("已核对。")))
    case = scenario(
        "todo_prefix",
        lambda: script,
        tools=lambda _: [todo_write, echo_tool(READER_TOOL)],
        state_factory=lambda tid: _state(tid, compact=compact, active=active),
        context_window=_WINDOW,
    )
    result = await record(case)
    calls = [json.loads(entry["body"]) for entry in result["wire"]]
    assert len(calls) == (2 if compact else 1)
    if compact:
        assert calls[0]["extra"]["purpose"] == "compaction_summary"
        assert todo_write.description not in calls[0]["messages"][0]["content"]
        assert CONTEXT_RESET_TEXT in calls[-1]["messages"][-1]["content"]
    return calls[-1]


def _bytes(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


@pytest.mark.asyncio
async def test_compacted_todo_keeps_system_and_tools_in_their_own_fields() -> None:
    baseline = await _capture(compact=False, active=False)
    prefix = baseline["messages"][0]
    assert prefix["role"] == "system" and DEFINITION_PROTOCOL in prefix["content"]
    assert LITE_TODO_REMINDER.encode() not in _bytes(baseline)
    tools = baseline["extra"]["tools"]
    assert {tool["function"]["name"] for tool in tools} == {READER_TOOL, TODO_TOOL_NAME}
    [definition] = [tool["function"] for tool in tools if tool["function"]["name"] == TODO_TOOL_NAME]
    assert definition["description"] == todo_write.description
    local = messages_body(baseline, stream=True)
    for compact, active in ((False, True), (True, True), (True, False)):
        wire = await _capture(compact=compact, active=active)
        assert _bytes(wire["messages"][0]) == _bytes(prefix)
        assert _bytes(wire["extra"]["tools"]) == _bytes(tools)
        body = messages_body(wire, stream=True)
        assert _bytes(body["system"]) == _bytes(local["system"])
        assert _bytes(body["tools"]) == _bytes(local["tools"])
        assert {tool["name"] for tool in body["tools"]} == {READER_TOOL, TODO_TOOL_NAME}
        for tool in body["tools"]:
            assert tool["description"] and tool["description"] not in body["system"]
        assert _STEP not in body["system"] and LITE_TODO_REMINDER not in body["system"]
        assert LITE_TODO_REMINDER.encode() not in _bytes(body["tools"])
        last = wire["messages"][-1]
        assert last["role"] == "user"
        assert _bytes(body).count(LITE_TODO_REMINDER.encode()) == int(active)
        if active:
            head, end, tail = last["content"].partition(f"</{HEAD_TAG}>")
            assert head.startswith(f"<{HEAD_TAG}>") and end and LITE_TODO_REMINDER not in tail
            assert f"todos: <todos(1/1):{_STEP}> {LITE_TODO_REMINDER}" in head
