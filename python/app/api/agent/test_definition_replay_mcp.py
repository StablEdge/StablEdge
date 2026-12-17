"""MCP 索引轮内变化的回放一致性（W2 即时生效）。

第一轮 head 带 ``mcp``（一台服务器）；工具执行期间设置页又启用了一台，工具结果末尾追加了
``mcp`` 的 reminder。第二轮的 head 不再重复 ``mcp``，回放出的前缀与第一轮实际发出的逐字节一致，
装配结果与金样一致。金样与 ``definition_replay_expected.json`` 分开，确认是有意改动后设
``STABLEDGE_UPDATE_GOLDEN=1`` 重跑本文件更新。
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from app.agent.nodes.definition_reminder import escape_tool_messages
from app.agent.prompts.definition import compose_message, decide_head, render_reminder, tool_result_content
from app.agent.prompts.definition_keys import HEAD_MCP, HEAD_MODE, HEAD_SCOPE, HEAD_TIME
from app.api.agent.contracts import HistoryItem
from app.api.agent.definition_message import decide_turn_head
from app.api.agent.message_builder import _build_messages
from app.llm.proxy.serialization import _messages_to_dicts
from app.mcp.index_prompt import server_index_text
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage

GOLDEN_UPDATE_ENV = "STABLEDGE_UPDATE_GOLDEN"
GOLDEN_PATH = Path(__file__).parent / "testdata" / "definition_replay_mcp_expected.json"

INDEX_BEFORE = server_index_text([{"name": "fs", "description": "文件"}])
INDEX_AFTER = server_index_text([{"name": "fs", "description": "文件"}, {"name": "web", "description": "网页"}])
FIRST_VALUES: dict[str, str | None] = {
    HEAD_TIME: "2026-11-05T08:00Z · 中国标准时间 (UTC+08:00)",
    HEAD_SCOPE: "文件访问范围：工作区。默认工作目录：D:\\repo。",
    HEAD_MODE: "agent",
    HEAD_MCP: INDEX_BEFORE,
}
SECOND_VALUES: dict[str, str | None] = {
    **FIRST_VALUES,
    HEAD_TIME: "2026-11-05T08:05Z · 中国标准时间 (UTC+08:00)",
    HEAD_MCP: INDEX_AFTER,
}
FIRST_BODY = "查一下 a.py"
SECOND_BODY = "现在用 web 查一下"
TOOL_CALL = {"id": "call-1", "name": "text_file", "args": {"action": "read", "path": "src/a.py"}}
TOOL_RAW = "print('hi')\n"
FINAL_ANSWER = "看完了。"


def _dump(messages: list[BaseMessage]) -> str:
    return json.dumps(_messages_to_dicts(messages), ensure_ascii=False, sort_keys=True)


def _first_turn() -> tuple[str, dict[str, Any], dict[str, str]]:
    head, seen = decide_turn_head(FIRST_VALUES, [], {})
    return compose_message(head=head.entries, body=FIRST_BODY), head.state, seen


def _in_turn_reminder(seen: dict[str, str]) -> tuple[str, dict[str, Any]]:
    """运行时：工具批次后重算 mcp 键，与轮初后的 seen 比较（同 ``apply_definition_reminder``）。"""
    decision = decide_head({HEAD_MCP: INDEX_AFTER}, seen)
    assert decision.entries == {HEAD_MCP: INDEX_AFTER}
    return render_reminder(decision.entries), decision.state


def _turn() -> tuple[list[HistoryItem], str, list[BaseMessage]]:
    first_message, first_state, seen = _first_turn()
    reminder, reminder_state = _in_turn_reminder(seen)
    (escaped,) = escape_tool_messages([ToolMessage(content=TOOL_RAW, tool_call_id=TOOL_CALL["id"])])
    assert isinstance(escaped.content, str)
    runtime: list[BaseMessage] = [
        HumanMessage(content=first_message),
        AIMessage(content="", tool_calls=[TOOL_CALL]),
        escaped.model_copy(update={"content": tool_result_content(escaped.content, reminder)}),
        AIMessage(content=FINAL_ANSWER),
    ]
    history = [
        HistoryItem(type="human", role="user", content=first_message, definition_state=first_state),
        HistoryItem(type="ai", role="assistant", content="", tool_calls=[TOOL_CALL]),
        HistoryItem(
            type="tool",
            role="tool",
            content=TOOL_RAW,
            tool_call_id=TOOL_CALL["id"],
            definition_reminder=reminder,
            definition_state=reminder_state,
        ),
        HistoryItem(type="ai", role="assistant", content=FINAL_ANSWER),
    ]
    head, _seen = decide_turn_head(SECOND_VALUES, history, {})
    return history, compose_message(head=head.entries, body=SECOND_BODY), runtime


def test_second_turn_head_does_not_repeat_the_reminded_index() -> None:
    history, _message, _runtime = _turn()
    head, _seen = decide_turn_head(SECOND_VALUES, history, {})
    assert head.entries == {HEAD_TIME: SECOND_VALUES[HEAD_TIME]}


def test_replayed_prefix_matches_what_the_first_turn_sent() -> None:
    history, second_message, runtime = _turn()
    replayed = _messages_to_dicts(_build_messages(history, second_message))
    expected = _messages_to_dicts(runtime)
    assert json.dumps(replayed[: len(expected)], ensure_ascii=False) == json.dumps(expected, ensure_ascii=False)
    assert replayed[-1] == {"role": "user", "content": second_message}


def test_same_history_replays_byte_for_byte() -> None:
    history, second_message, _runtime = _turn()
    first = _dump(_build_messages(history, second_message))
    again = _dump(_build_messages([item.model_copy(deep=True) for item in history], second_message))
    assert first == again


def test_assembled_messages_match_golden() -> None:
    history, second_message, _runtime = _turn()
    actual = json.loads(_dump(_build_messages(history, second_message)))
    if os.environ.get(GOLDEN_UPDATE_ENV):
        GOLDEN_PATH.parent.mkdir(parents=True, exist_ok=True)
        GOLDEN_PATH.write_text(json.dumps(actual, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    expected = json.loads(GOLDEN_PATH.read_text(encoding="utf-8"))
    assert actual == expected, f"装配结果与金样不一致；确认是有意改动后设 {GOLDEN_UPDATE_ENV}=1 重跑以更新"
