"""缺值被补成 ``""`` 的调用：只报真正被补的字段名，三个出口（ToolMessage / 主流程事件 / 子代理事件）逐字一致。"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any
from unittest.mock import patch

import pytest

from app.agent.eventbus.testing import LcReplayMixin
from app.agent.nodes import definition_reminder
from app.agent.nodes import tool_node as tool_node_module
from app.agent.nodes.tool_node import make_tool_node
from app.agent.services.repaired_arguments import (
    ARGUMENTS_REPAIRED_FIELDS_KEY,
    ARGUMENTS_REPAIRED_NOTICE,
    mark_repaired_calls,
    with_call_notices,
)
from app.agent.services.wire_calls import call_run_metadata
from app.agent.services.wrapped_arguments import ARGUMENTS_UNWRAPPED_KEY, ARGUMENTS_UNWRAPPED_NOTICE
from app.api.agent import stream_routes
from app.llm.proxy import stream_events as stream_events_mod
from app.llm.proxy.tool_args_repair import KEY_NAME_MAX_CHARS, ToolArgsScanner, repair_missing_values
from app.llm.proxy.tool_call_guard import REPAIRED_TOOL_ARGS_KWARG
from app.primitives.messages import AIMessage, ToolMessage
from app.primitives.tools import StructuredTool
from app.tools.delegate_stream import consume_subagent_events

_SECRET_VALUE = "placeholder-body-text"
_REPAIRED_ARGS = '{"path": "a.txt", "old_text": "' + _SECRET_VALUE + '", "new_text": }'
_NOTICE = ARGUMENTS_REPAIRED_NOTICE.format(fields="new_text")


def _tool_event(args: str, call_id: str = "call_1") -> dict[str, Any]:
    function = {"name": "editor", "arguments": args}
    return {"type": "delta", "tool_calls": [{"index": 0, "id": call_id, "function": function}]}


def _stream_extra(events: list[dict[str, Any]]) -> dict[str, Any]:
    acc: dict[int, dict] = {}
    extra: dict[str, Any] = {}
    for event in events:
        for chunk, _ in stream_events_mod._iter_event_chunks(event, acc):
            if chunk is stream_events_mod._STREAM_DONE:
                return extra
            extra.update(chunk.message.additional_kwargs)
    return extra


def test_scanner_records_only_the_names_of_filled_fields() -> None:
    scanner = ToolArgsScanner()
    scanner.feed('{"keep": "x", "new_text": ')
    scanner.feed('}, "edits": [{"old_text": , "a": 1}]}')
    assert scanner.repaired_fields == ["new_text", "old_text"]
    assert repair_missing_values('{"a": "b"}') == ('{"a": "b"}', 0)


def test_scanner_caps_remembered_key_length() -> None:
    scanner = ToolArgsScanner()
    scanner.feed('{"' + "k" * (KEY_NAME_MAX_CHARS * 2) + '": }')
    assert scanner.repaired_fields == ["k" * KEY_NAME_MAX_CHARS]


def test_stream_done_reports_repaired_fields_without_values() -> None:
    extra = _stream_extra([_tool_event(_REPAIRED_ARGS), {"type": "done"}])
    assert extra[REPAIRED_TOOL_ARGS_KWARG] == [{"id": "call_1", "fields": ["new_text"]}]
    assert _SECRET_VALUE not in json.dumps(extra[REPAIRED_TOOL_ARGS_KWARG])


def test_stream_done_without_repair_adds_nothing() -> None:
    extra = _stream_extra([_tool_event('{"path": "a.txt", "new_text": ""}'), {"type": "done"}])
    assert REPAIRED_TOOL_ARGS_KWARG not in extra


def test_notice_lists_fields_and_stacks_after_unwrap_notice() -> None:
    meta = {ARGUMENTS_REPAIRED_FIELDS_KEY: ["new_text", "old_text"]}
    assert with_call_notices("ok", meta) == f"{ARGUMENTS_REPAIRED_NOTICE.format(fields='new_text、old_text')}\nok"
    both = with_call_notices("ok", {**meta, ARGUMENTS_UNWRAPPED_KEY: True})
    assert both.endswith(f"{ARGUMENTS_UNWRAPPED_NOTICE}\nok") and both.startswith("[参数已自动修复]")
    assert with_call_notices("ok", {ARGUMENTS_REPAIRED_FIELDS_KEY: []}) == "ok"
    assert with_call_notices("ok", None) == "ok"


def test_only_registered_calls_are_marked() -> None:
    message = AIMessage(content="", additional_kwargs={REPAIRED_TOOL_ARGS_KWARG: [{"id": "c1", "fields": ["x"]}]})
    marked = mark_repaired_calls([{"id": "c1", "args": {}}, {"id": "c2", "args": {}}], message)
    assert marked[0][ARGUMENTS_REPAIRED_FIELDS_KEY] == ["x"]
    assert ARGUMENTS_REPAIRED_FIELDS_KEY not in marked[1]
    assert call_run_metadata(marked[1])[ARGUMENTS_REPAIRED_FIELDS_KEY] == []


def _editor() -> StructuredTool:
    async def _run(path: str, new_text: str = "") -> str:
        return f"改了 {path}"

    return StructuredTool.from_function(coroutine=_run, name="editor", description="改文件")


async def _tool_message(repaired: list[dict[str, Any]] | None) -> str:
    async def capture(name, data, **_kwargs):  # noqa: ARG001
        return None

    extra = {REPAIRED_TOOL_ARGS_KWARG: repaired} if repaired else {}
    call = {"id": "c1", "name": "editor", "args": {"path": "a.txt", "new_text": ""}}
    state = {
        "messages": [AIMessage(content="", tool_calls=[call], additional_kwargs=extra)],
        "tool_results": [],
        "chat_mode": "agent",
        "active_skills": [],
        "safety_confirmation_override": False,
    }
    with (
        patch.object(tool_node_module, "dispatch", capture),
        patch.object(definition_reminder, "dispatch", capture),
    ):
        update = await make_tool_node([_editor()])(state, {"metadata": {"thread_id": "t1"}})  # type: ignore[arg-type]
    return str(next(m for m in update["messages"] if isinstance(m, ToolMessage)).content)


class _Graph(LcReplayMixin):
    def __init__(self, events: list[dict]) -> None:
        self._events = events

    def astream_events(self, _state: dict, *, config: dict | None = None, version: str = "v2"):  # noqa: ARG002
        async def _iter():
            for event in self._events:
                yield event

        return _iter()


def _end_event(metadata: dict[str, Any]) -> dict[str, Any]:
    return {
        "event": "on_tool_end",
        "name": "editor",
        "run_id": "run-1",
        "metadata": {"tool_call_id": "c1", **metadata},
        "data": {"output": "改了 a.txt"},
    }


async def _main_stream_output(metadata: dict[str, Any]) -> str:
    log = logging.getLogger("test.repaired.args")
    log.addHandler(logging.NullHandler())
    log.propagate = False
    with patch.object(stream_routes, "drain_agent_outputs", return_value=[]):
        frames = [
            frame
            async for frame in stream_routes._react_event_stream(
                graph=_Graph([_end_event(metadata)]),
                initial_state={},
                config_dict={},
                cancel_event=asyncio.Event(),
                thread_id="t1",
                mention_users=None,
                user_message_preview="",
                log=log,
            )
        ]
    return json.loads(frames[0][len("data: ") :].strip())["output"]


async def _subagent_stream_output(metadata: dict[str, Any]) -> str:
    calls: list[tuple[str, dict]] = []

    async def emit(name: str, data: dict) -> None:
        calls.append((name, data))

    await consume_subagent_events(_Graph([_end_event(metadata)]), {}, {}, worker_id="w1", emit=emit)
    return calls[0][1]["output"]


@pytest.mark.asyncio
async def test_tool_message_main_stream_and_subagent_stream_are_byte_identical() -> None:
    repaired = [{"id": "c1", "fields": ["new_text"]}]
    message = AIMessage(content="", additional_kwargs={REPAIRED_TOOL_ARGS_KWARG: repaired})
    metadata = call_run_metadata(mark_repaired_calls([{"id": "c1", "name": "editor", "args": {}}], message)[0])

    tool_text = await _tool_message(repaired)
    assert tool_text == f"{_NOTICE}\n改了 a.txt"
    assert await _main_stream_output(metadata) == tool_text
    assert await _subagent_stream_output(metadata) == tool_text


@pytest.mark.asyncio
async def test_unrepaired_call_has_no_notice_anywhere() -> None:
    metadata = call_run_metadata({"id": "c1", "name": "editor", "args": {}})
    assert await _tool_message(None) == "改了 a.txt"
    assert await _main_stream_output(metadata) == "改了 a.txt"
    assert await _subagent_stream_output(metadata) == "改了 a.txt"
