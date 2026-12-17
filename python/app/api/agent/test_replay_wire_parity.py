"""轮内发给模型的 messages 与下一轮 ``_build_messages`` 回放前缀逐条 sha256 一致（分项场景）。

前端「帧 → 段落 → HistoryItem」的一半由 vitest 覆盖（historyWhitespaceText / historyIterationThinking /
hiddenTools），这里用同形 HistoryItem 对照 Python 一侧的序列化。
"""

from __future__ import annotations

import hashlib
import json

from app.api.agent.contracts import HistoryItem
from app.api.agent.message_builder import _build_messages
from app.llm.proxy.serialization import _messages_to_dicts
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage

USER_TEXT = "继续"
NEXT_USER_TEXT = "好的"


def _sha(messages: list[dict]) -> list[str]:
    return [hashlib.sha256(json.dumps(m, ensure_ascii=False).encode()).hexdigest() for m in messages]


def _assert_prefix(runtime: list[BaseMessage], history: list[HistoryItem]) -> None:
    expected = _messages_to_dicts(runtime)
    replayed = _messages_to_dicts(_build_messages(history, NEXT_USER_TEXT))[: len(expected)]
    assert _sha(replayed) == _sha(expected)


def test_whitespace_text_with_thinking_replays_byte_for_byte() -> None:
    """运行态：thinking 增量聚合在 additional_kwargs.thinking；前端回放给 reasoning_content。"""
    whitespace = "\n\n"
    runtime: list[BaseMessage] = [
        HumanMessage(content=USER_TEXT),
        AIMessage(content=whitespace, additional_kwargs={"thinking": "想一下"}),
        AIMessage(content="计划正文"),
    ]
    history = [
        HistoryItem(type="human", role="user", content=USER_TEXT),
        HistoryItem(type="ai", role="assistant", content=whitespace, additional_kwargs={"reasoning_content": "想一下"}),
        HistoryItem(type="ai", role="assistant", content="计划正文"),
    ]
    _assert_prefix(runtime, history)
