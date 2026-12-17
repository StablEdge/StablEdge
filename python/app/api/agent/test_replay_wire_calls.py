"""工具调用按模型原样回放：tool_node 改写调用 → tool_start 帧的 wire_name / wire_args → 下一轮回放。

前端「帧 → 段落 → HistoryToolCall（wire_args 原串、args 置空）」由 vitest ``historyWireToolCall`` 覆盖；
这里锁 sidecar 一侧：帧字段取自模型原样调用，回放时优先解析原串，两轮 ``json.dumps`` 逐字节一致。
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from typing import Any
from unittest.mock import patch

import pytest

from app.agent.nodes import definition_reminder
from app.agent.nodes import tool_node as tool_node_module
from app.agent.nodes.tool_node import make_tool_node
from app.agent.prompts.definition_providers import history_skills
from app.agent.services.wire_calls import WIRE_CALL_METADATA_KEY
from app.api.agent import stream_routes
from app.api.agent.contracts import HistoryItem
from app.api.agent.message_builder import _build_messages
from app.api.agent.sse import SSE
from app.api.agent.test_stream_routes import _drain, _DummyGraph, _parse_frames, _quiet_logger
from app.llm.proxy.serialization import _messages_to_dicts
from app.llm.proxy.tool_call import history_call_args, reshape_history_calls
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from app.primitives.tools import StructuredTool
from app.skills.registry import SkillMetadata, SkillRegistry

READER = "pdf_read"
USER_TEXT = "读一下"
NEXT_USER_TEXT = "好的"
OUTPUT = "内容"
SECRET = "sk-live-should-not-leak"
#: JSON.parse 有损的三种情形：浮点 30.0、超过 2^53 的整数、整数键（JS 会把它提到前面）。
LOSSY_ARGS: dict[str, Any] = {"b": 1, "10": "x", "ratio": 30.0, "big": 2**53 + 1}


def _reader() -> StructuredTool:
    async def _run(path: str) -> str:  # noqa: ARG001
        return OUTPUT

    return StructuredTool.from_function(coroutine=_run, name=READER, description="读文件")


async def _tool_start_frames(calls: list[dict]) -> list[dict]:
    """真跑 tool_node，把每次执行的工具 run metadata 交给流层，取出 tool_start 帧。"""
    captured: list[tuple[str, dict, dict]] = []
    reader = _reader()
    original = StructuredTool.ainvoke

    async def spy(self, tool_input, config=None, **kwargs):  # noqa: ANN001
        captured.append((self.name, dict(tool_input), dict((config or {}).get("metadata") or {})))
        return await original(self, tool_input, config=config, **kwargs)

    async def quiet(*_args, **_kwargs):
        return None

    node = make_tool_node([reader])
    state = {
        "messages": [AIMessage(content="", tool_calls=calls)],
        "tool_results": [],
        "chat_mode": "agent",
        "safety_confirmation_override": False,
    }
    with (
        patch.object(StructuredTool, "ainvoke", spy),
        patch.object(tool_node_module, "dispatch", quiet),
        patch.object(definition_reminder, "dispatch", quiet),
    ):
        await node(state, {"metadata": {"thread_id": "t1"}})  # type: ignore[arg-type]
    events = [
        {"event": "on_tool_start", "name": name, "metadata": metadata, "data": {"input": tool_input}}
        for name, tool_input, metadata in captured
    ]
    return await _frames(events)


async def _frames(events: list[dict]) -> list[dict]:
    raw = await _drain(
        stream_routes._react_event_stream(
            graph=_DummyGraph(events),
            initial_state={},
            config_dict={},
            cancel_event=asyncio.Event(),
            thread_id="thread",
            mention_users=None,
            user_message_preview="",
            log=_quiet_logger("test.replay.wire_calls"),
        )
    )
    return [frame for frame in _parse_frames(raw) if frame["type"] == SSE.TOOL_START]


def _sha(messages: list[dict]) -> list[str]:
    return [hashlib.sha256(json.dumps(m, ensure_ascii=False).encode()).hexdigest() for m in messages]


def _assert_replays(call: dict, frame: dict) -> None:
    """前端按帧落库：没有流式参数时用 wire_name / wire_args，没有 wire 字段时用 tool / input。"""
    history_call = {
        "id": call["id"],
        "name": frame.get("wire_name") or frame["tool"],
        "args": {},
        "wire_args": frame.get("wire_args", frame["input"]),
    }
    runtime: list[BaseMessage] = [
        HumanMessage(content=USER_TEXT),
        AIMessage(content="", tool_calls=[call]),
        ToolMessage(content=OUTPUT, tool_call_id=call["id"]),
    ]
    history = [
        HistoryItem(type="human", role="user", content=USER_TEXT),
        HistoryItem(type="ai", role="assistant", content="", tool_calls=[history_call]),
        HistoryItem(type="tool", role="tool", content=OUTPUT, tool_call_id=call["id"]),
    ]
    expected = _messages_to_dicts(runtime)
    replayed = _messages_to_dicts(_build_messages(history, NEXT_USER_TEXT))[: len(expected)]
    assert _sha(replayed) == _sha(expected)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "call",
    [
        # 延迟调用：arguments 写成 JSON 字符串、键序与真实工具不同。
        {
            "id": "c-def",
            "name": "call_deferred_tool",
            "args": {"arguments": json.dumps({"path": "a.pdf"}), "name": READER},
        },
        # 参数被包进 input。
        {"id": "c-wrap", "name": READER, "args": {"input": json.dumps({"path": "b.pdf"})}},
    ],
)
async def test_rewritten_calls_carry_the_model_call_and_replay_byte_for_byte(call: dict) -> None:
    (frame,) = await _tool_start_frames([call])
    assert frame["tool"] == READER
    assert frame["wire_name"] == call["name"]
    assert json.loads(frame["wire_args"]) == call["args"]
    _assert_replays(call, frame)


@pytest.mark.asyncio
async def test_unchanged_call_has_no_wire_fields() -> None:
    call = {"id": "c-plain", "name": READER, "args": {"path": "c.pdf"}}
    (frame,) = await _tool_start_frames([call])
    assert "wire_name" not in frame and "wire_args" not in frame
    _assert_replays(call, frame)


@pytest.mark.asyncio
async def test_plugin_wire_args_are_redacted() -> None:
    metadata = {
        "tool_call_id": "c-plug",
        WIRE_CALL_METADATA_KEY: {"name": "call_deferred_tool", "args": {"name": "plugin_worker", "token": SECRET}},
    }
    events = [{"event": "on_tool_start", "name": "plugin_worker", "metadata": metadata, "data": {"input": {}}}]
    (frame,) = await _frames(events)
    assert SECRET not in json.dumps(frame, ensure_ascii=False)
    assert frame["wire_name"] == "call_deferred_tool"


@pytest.mark.parametrize("key", ["ratio", "big", "10"])
def test_lossy_json_values_survive_two_rounds(key: str) -> None:
    runtime = _messages_to_dicts([AIMessage(content="", tool_calls=[{"id": "c", "name": "calc", "args": LOSSY_ARGS}])])
    wire_args = json.dumps(LOSSY_ARGS, ensure_ascii=False)
    history_call = {"id": "c", "name": "calc", "args": {}, "wire_args": wire_args}
    replayed = _messages_to_dicts([AIMessage(content="", tool_calls=reshape_history_calls([history_call]))])
    assert replayed[0]["tool_calls"][0]["function"]["arguments"] == runtime[0]["tool_calls"][0]["function"]["arguments"]
    assert f'"{key}"' in replayed[0]["tool_calls"][0]["function"]["arguments"]
    # 前端 JSON.parse → JSON.stringify 之后再交回的旧形状做不到（这正是改用原串的原因）。
    js_roundtrip = {"10": "x", "b": 1, "ratio": 30, "big": 2**53}
    assert json.dumps(js_roundtrip, ensure_ascii=False) != wire_args


def test_legacy_payload_with_only_args_still_works() -> None:
    assert history_call_args({"id": "c", "name": "t", "args": {"path": "a"}}) == {"path": "a"}
    assert reshape_history_calls([{"id": "c", "name": "t", "args": {"path": "a"}}])[0]["args"] == {"path": "a"}
    assert history_call_args({"id": "c", "name": "t"}) == {}


def test_unparsable_wire_args_fall_back_to_args(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.DEBUG, logger="app.llm.proxy.tool_call"):
        assert history_call_args({"id": "c", "args": {"path": "a"}, "wire_args": "[1, 2]"}) == {"path": "a"}
        assert history_call_args({"id": "c", "args": {"path": "a"}, "wire_args": "{not json"}) == {"path": "a"}
    assert "falling back to args" in caplog.text
    assert history_call_args({"id": "c", "args": {"path": "a"}, "wire_args": "   "}) == {"path": "a"}


def test_history_skills_read_wire_args() -> None:
    registry = SkillRegistry()
    registry.register(SkillMetadata(name="docx", description="Word 文档", paths=["**/*.docx"]))
    wire = json.dumps({"name": "office", "arguments": {"path": "b.docx"}})
    item = HistoryItem(
        type="ai",
        role="assistant",
        content="",
        tool_calls=[{"id": "c", "name": "call_deferred_tool", "args": {}, "wire_args": wire}],
    )
    assert history_skills(registry, [item]) == ["docx"]
