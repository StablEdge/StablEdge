"""redacted_thinking / 仅签名 thinking 块的 sidecar 兼容回归。

DAB 录制与回放中会出现两种新块：

- ``{"type": "redacted_thinking", "data": "...", "signature"?: "..."}``；
- 仅带 ``signature`` 的 thinking 块（``thinking == ""`` 或缺 ``thinking`` 字段）。

契约：不报错、不丢该轮历史；回放给 DAB 时 data / signature 逐字节原样带回，
不过滤、不压缩、不截断；不向前端外发任何可见思考文本。
"""

from __future__ import annotations

import copy
import json
import unittest

from app.agent.context.cache_metadata import build_context_meta
from app.api.agent.contracts import HistoryItem
from app.api.agent.message_builder import _build_messages
from app.api.agent.sse import SSE
from app.api.agent.stream_chunks import _normalize_chunk
from app.llm.proxy import stream_events as stream_events_mod
from app.llm.proxy.constants import (
    BLOCK_FIELD_DATA,
    BLOCK_FIELD_SIGNATURE,
    BLOCK_FIELD_THINKING,
    BLOCK_FIELD_TYPE,
    CONTENT_BLOCK_REDACTED_THINKING,
    CONTENT_BLOCK_TEXT,
    CONTENT_BLOCK_THINKING,
    THINKING_CONTENT_BLOCK_TYPES,
)
from app.llm.proxy.serialization import _messages_to_dicts
from app.primitives.messages import AIMessage, AIMessageChunk, HumanMessage

_THINKING_BLOCKS_KEY = "thinking_blocks"
# 刻意包含 base64 填充、斜杠、加号、非 ASCII 与转义敏感字符，验证逐字节不变。
_REDACTED_DATA = 'EmwKAhgBEgy3va3pzix/LafPsn4aDFIT2Xlxh0L5L8rLVyIw+/=\\"ü' + "A" * 4096
_SIGNATURE = "ErUBCkYIBhgCIkB0c2lnbmF0dXJl/+=" + "B" * 512
_REDACTED_BLOCK = {
    BLOCK_FIELD_TYPE: CONTENT_BLOCK_REDACTED_THINKING,
    BLOCK_FIELD_DATA: _REDACTED_DATA,
    BLOCK_FIELD_SIGNATURE: _SIGNATURE,
}
_REDACTED_NO_SIGNATURE = {BLOCK_FIELD_TYPE: CONTENT_BLOCK_REDACTED_THINKING, BLOCK_FIELD_DATA: _REDACTED_DATA}
_SIGNATURE_ONLY_EMPTY = {
    BLOCK_FIELD_TYPE: CONTENT_BLOCK_THINKING,
    BLOCK_FIELD_THINKING: "",
    BLOCK_FIELD_SIGNATURE: _SIGNATURE,
}
_SIGNATURE_ONLY_MISSING = {BLOCK_FIELD_TYPE: CONTENT_BLOCK_THINKING, BLOCK_FIELD_SIGNATURE: _SIGNATURE}
_ALL_BLOCKS = [_REDACTED_BLOCK, _REDACTED_NO_SIGNATURE, _SIGNATURE_ONLY_EMPTY, _SIGNATURE_ONLY_MISSING]


def _wire(value: object) -> str:
    """与 request 层发往 DAB 的 JSON 编码口径一致（ensure_ascii=False）。"""
    return json.dumps(value, ensure_ascii=False)


class ConstantsTests(unittest.TestCase):
    def test_wire_literals(self) -> None:
        self.assertEqual(CONTENT_BLOCK_REDACTED_THINKING, "redacted_thinking")
        self.assertEqual(CONTENT_BLOCK_THINKING, "thinking")
        self.assertIn(CONTENT_BLOCK_REDACTED_THINKING, THINKING_CONTENT_BLOCK_TYPES)


class SerializationReplayTests(unittest.TestCase):
    def test_thinking_blocks_replayed_byte_for_byte(self) -> None:
        blocks = copy.deepcopy(_ALL_BLOCKS)
        ai = AIMessage(content="answer", additional_kwargs={_THINKING_BLOCKS_KEY: blocks})
        entry = _messages_to_dicts([HumanMessage(content="q"), ai])[1]
        self.assertEqual(entry[_THINKING_BLOCKS_KEY], _ALL_BLOCKS)
        self.assertEqual(_wire(entry[_THINKING_BLOCKS_KEY]), _wire(_ALL_BLOCKS))
        self.assertEqual(entry[_THINKING_BLOCKS_KEY][0][BLOCK_FIELD_DATA], _REDACTED_DATA)
        self.assertEqual(entry[_THINKING_BLOCKS_KEY][0][BLOCK_FIELD_SIGNATURE], _SIGNATURE)
        # 仅签名块不得被补出 thinking 字段，也不得产生 reasoning_content。
        self.assertNotIn(BLOCK_FIELD_THINKING, entry[_THINKING_BLOCKS_KEY][3])
        self.assertNotIn("reasoning_content", entry)

    def test_content_list_keeps_new_blocks_when_tool_calls_strip_tool_use(self) -> None:
        content = [
            copy.deepcopy(_REDACTED_BLOCK),
            copy.deepcopy(_SIGNATURE_ONLY_MISSING),
            {BLOCK_FIELD_TYPE: CONTENT_BLOCK_TEXT, "text": "hi"},
            {BLOCK_FIELD_TYPE: "tool_use", "id": "call_1", "name": "x", "input": {}},
        ]
        ai = AIMessage(content=content, tool_calls=[{"id": "call_1", "name": "x", "args": {}}])
        entry = _messages_to_dicts([ai])[0]
        self.assertEqual(entry["content"], content[:3])
        self.assertEqual(_wire(entry["content"][0]), _wire(_REDACTED_BLOCK))

    def test_content_list_without_tool_calls_is_untouched(self) -> None:
        content = [copy.deepcopy(_REDACTED_NO_SIGNATURE), copy.deepcopy(_SIGNATURE_ONLY_EMPTY)]
        entry = _messages_to_dicts([AIMessage(content=content)])[0]
        self.assertEqual(entry["content"], [_REDACTED_NO_SIGNATURE, _SIGNATURE_ONLY_EMPTY])


class StreamEventTests(unittest.TestCase):
    def test_done_event_redacted_blocks_land_in_additional_kwargs(self) -> None:
        event = {"type": "done", _THINKING_BLOCKS_KEY: copy.deepcopy(_ALL_BLOCKS)}
        out = list(stream_events_mod._iter_event_chunks(event, {}))
        kwargs_chunks = [
            chunk.message.additional_kwargs[_THINKING_BLOCKS_KEY]
            for chunk, _ in out
            if hasattr(chunk, "message") and _THINKING_BLOCKS_KEY in chunk.message.additional_kwargs
        ]
        self.assertEqual(kwargs_chunks, [_ALL_BLOCKS])
        self.assertIs(out[-1][0], stream_events_mod._STREAM_DONE)

    def test_non_stream_response_keeps_redacted_blocks(self) -> None:
        data = {"choices": [{"message": {"content": "ok", _THINKING_BLOCKS_KEY: copy.deepcopy(_ALL_BLOCKS)}}]}
        result = stream_events_mod._chat_result_from_generate_data(data)
        message = result.generations[0].message
        self.assertEqual(_wire(message.additional_kwargs[_THINKING_BLOCKS_KEY]), _wire(_ALL_BLOCKS))
        self.assertEqual(message.content, "ok")


class NormalizeChunkTests(unittest.TestCase):
    def test_redacted_and_signature_only_content_blocks_emit_no_text(self) -> None:
        chunk = AIMessageChunk(content=copy.deepcopy(_ALL_BLOCKS))
        events = _normalize_chunk(chunk)
        self.assertEqual(events, [])

    def test_text_alongside_redacted_block_still_streams(self) -> None:
        chunk = AIMessageChunk(
            content=[copy.deepcopy(_REDACTED_BLOCK), {BLOCK_FIELD_TYPE: CONTENT_BLOCK_TEXT, "text": "hi"}]
        )
        events = _normalize_chunk(chunk)
        self.assertEqual(events, [{"type": SSE.TOKEN, "content": "hi"}])

    def test_thinking_blocks_frame_carries_redacted_blocks_verbatim(self) -> None:
        chunk = AIMessageChunk(content="", additional_kwargs={_THINKING_BLOCKS_KEY: copy.deepcopy(_ALL_BLOCKS)})
        events = _normalize_chunk(chunk)
        self.assertEqual([e["type"] for e in events], [SSE.THINKING_BLOCKS])
        self.assertEqual(_wire(events[0]["blocks"]), _wire(_ALL_BLOCKS))


class HistoryReplayTests(unittest.TestCase):
    def _history(self) -> list[HistoryItem]:
        return [
            HistoryItem(type="human", role="user", content="q"),
            HistoryItem(
                type="ai",
                role="assistant",
                content="answer",
                additional_kwargs={_THINKING_BLOCKS_KEY: copy.deepcopy(_ALL_BLOCKS)},
            ),
        ]

    def test_history_round_trip_reaches_wire_unchanged(self) -> None:
        msgs = _build_messages(self._history(), "next")
        entries = _messages_to_dicts(msgs)
        assistant = [e for e in entries if e["role"] == "assistant"]
        self.assertEqual(len(assistant), 1)
        self.assertEqual(assistant[0]["content"], "answer")
        self.assertEqual(_wire(assistant[0][_THINKING_BLOCKS_KEY]), _wire(_ALL_BLOCKS))

    def test_history_prefix_fingerprint_is_stable(self) -> None:
        def meta() -> dict:
            return build_context_meta(
                system_content="s",
                tools=[],
                messages=_build_messages(self._history(), "next"),
                compacted=False,
                structure_fingerprint="",
                scope_fingerprint="",
            )

        self.assertEqual(meta()["history_prefix_fingerprint"], meta()["history_prefix_fingerprint"])


if __name__ == "__main__":
    unittest.main()
