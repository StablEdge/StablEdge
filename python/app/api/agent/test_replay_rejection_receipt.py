"""预检拦截回执的回放一致性（抓包 round-0008 idx 11）。

回执由系统写出，其中 ``<refreshed_project_instructions>`` 是真块；轮内 ToolMessage 不转义它。
结果帧落库后下一轮回放，必须与轮内发给模型的字节逐条相同，否则缓存前缀在这条 tool 消息断开。
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from unittest.mock import patch

from app.agent.constants import CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT
from app.agent.nodes.definition_reminder import escape_tool_messages
from app.agent.services.project_instruction_delivery import REFRESHED_RULES_TAG
from app.agent.services.project_instruction_rejections import refresh_rejections
from app.api.agent import stream_routes
from app.api.agent.contracts import HistoryItem
from app.api.agent.message_builder import _build_messages
from app.api.agent.sse import SSE
from app.api.agent.test_stream_routes import _drain, _DummyGraph, _parse_frames, _quiet_logger
from app.llm.proxy.serialization import _messages_to_dicts
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage

USER_TEXT = "读 README 第一行"
NEXT_USER_TEXT = "好的"
RULES = "# 规则\n- 比较用 a < b && b > c，不写 &amp; 实体\n- 标签 <tag/> 原样保留"
CALLS = [
    {"id": "call-rej-1", "name": "text_file", "args": {"action": "read", "path": "README.md"}},
    {"id": "call-rej-2", "name": "terminal", "args": {"action": "execute", "command": "echo a > b"}},
]


def _runtime_tool_messages() -> list[ToolMessage]:
    """tool_node 运行时：拒绝回执 → escape_tool_messages（只转义 definition 标签）。"""
    rejected = refresh_rejections(CALLS, CALLS, [], RULES)
    sent = escape_tool_messages([message for message, _ in rejected])
    return [message for message in sent if isinstance(message, ToolMessage)]


async def _frames_for(messages: list[ToolMessage]) -> list[dict]:
    events = [
        {
            "event": "on_custom_event",
            "name": CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT,
            "metadata": {},
            "data": {"tool": call["name"], "call_id": call["id"], "output": str(message.content)},
        }
        for call, message in zip(CALLS, messages, strict=True)
    ]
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
                log=_quiet_logger("test.replay.rejection"),
            )
        )
    return [frame for frame in _parse_frames(raw) if frame["type"] == SSE.TOOL_RESULT]


def _sha(messages: list[dict]) -> list[str]:
    return [hashlib.sha256(json.dumps(m, ensure_ascii=False).encode()).hexdigest() for m in messages]


def test_rejection_receipt_keeps_real_rule_block_in_runtime() -> None:
    first = str(_runtime_tool_messages()[0].content)
    assert f"<{REFRESHED_RULES_TAG}>" in first
    assert f"</{REFRESHED_RULES_TAG}>" in first
    assert "a < b && b > c" in first


def test_rejection_frame_output_equals_runtime_tool_message() -> None:
    runtime = _runtime_tool_messages()
    frames = asyncio.run(_frames_for(runtime))
    assert [frame["output"] for frame in frames] == [str(message.content) for message in runtime]


def test_rejection_receipt_replays_byte_for_byte() -> None:
    runtime_tools = _runtime_tool_messages()
    frames = asyncio.run(_frames_for(runtime_tools))
    runtime: list[BaseMessage] = [HumanMessage(content=USER_TEXT), AIMessage(content="", tool_calls=CALLS)]
    runtime += runtime_tools
    history = [
        HistoryItem(type="human", role="user", content=USER_TEXT),
        HistoryItem(type="ai", role="assistant", content="", tool_calls=CALLS),
        *[
            HistoryItem(type="tool", role="tool", content=frame["output"], tool_call_id=frame["call_id"])
            for frame in frames
        ],
    ]
    expected = _messages_to_dicts(runtime)
    replayed = _messages_to_dicts(_build_messages(history, NEXT_USER_TEXT))[: len(expected)]
    assert _sha(replayed) == _sha(expected)
