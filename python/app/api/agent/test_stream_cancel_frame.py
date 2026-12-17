"""P7-6 新增：`stream_routes._normalize_chunk` 与 cancel frame wire shape。

无法在不启 LangGraph 的前提下直接驱动 `stream_message`，但可以单独验证：

1. `_normalize_chunk` 对 thinking / token / tool_delta 的字段映射稳定；
2. `_ABORTED_DONE_FRAME` 与 stream 路由实际写入的格式逐字一致——这是
   前端识别"用户取消"的唯一标记，破坏即误判。
"""

import json
import unittest
from types import SimpleNamespace

from app.api.agent import cancel_state
from app.api.agent.stream_routes import _normalize_chunk


class NormalizeChunkTests(unittest.TestCase):
    def test_string_content_yields_token_event(self) -> None:
        chunk = SimpleNamespace(content="hello", additional_kwargs={})
        events = _normalize_chunk(chunk)
        self.assertEqual(events, [{"type": "token", "content": "hello"}])

    def test_list_content_text_blocks(self) -> None:
        chunk = SimpleNamespace(
            content=[
                {"type": "text", "text": "a"},
                {"type": "text_delta", "text": "b"},
            ],
            additional_kwargs={},
        )
        events = _normalize_chunk(chunk)
        self.assertEqual(
            events,
            [
                {"type": "token", "content": "a"},
                {"type": "token", "content": "b"},
            ],
        )

    def test_thinking_block_emits_thinking_event(self) -> None:
        chunk = SimpleNamespace(
            content=[{"type": "thinking", "thinking": "reason"}],
            additional_kwargs={},
        )
        events = _normalize_chunk(chunk)
        self.assertEqual(events, [{"type": "thinking", "content": "reason"}])

    def test_thinking_in_additional_kwargs(self) -> None:
        chunk = SimpleNamespace(content="", additional_kwargs={"thinking": "rk"})
        events = _normalize_chunk(chunk)
        self.assertIn({"type": "thinking", "content": "rk"}, events)

    def test_quota_settlement_becomes_explicit_control_event(self) -> None:
        settlement = {
            "schema_version": 1,
            "request_id": "d578f96f-f18f-4a02-b39d-e05bdfdbec9a",
            "state": "released",
            "reservation_id": "qr_fixture_001",
            "actual_units": None,
            "snapshot_revision": "rev-44",
            "error_code": None,
        }
        chunk = SimpleNamespace(
            content="",
            additional_kwargs={"quota_settlement": settlement},
        )
        self.assertEqual(
            _normalize_chunk(chunk),
            [{"type": "quota_settlement", "settlement": settlement}],
        )

    def test_enterprise_quota_is_forwarded(self) -> None:
        quota = {
            "yyyymm": 202608,
            "budget": "200.00000000",
            "used": "85.62000000",
            "remaining": "114.38000000",
            "unlimited": False,
            "source": "department",
        }
        chunk = SimpleNamespace(
            content="",
            additional_kwargs={"enterprise_quota": quota},
        )
        self.assertEqual(
            _normalize_chunk(chunk),
            [{"type": "enterprise_quota", "quota": quota}],
        )

    def test_usage_accounting_pending_is_forwarded(self) -> None:
        pending = {"code": "USAGE_ACCOUNTING_UNAVAILABLE", "settlement_event_uuid": "e" * 32}
        chunk = SimpleNamespace(content="", additional_kwargs={"usage_accounting_pending": pending})
        self.assertEqual(
            _normalize_chunk(chunk),
            [{"type": "usage_accounting_pending", **pending}],
        )
        empty = SimpleNamespace(content="", additional_kwargs={"usage_accounting_pending": {}})
        self.assertEqual(_normalize_chunk(empty), [])

    def test_tool_call_chunks_to_tool_delta(self) -> None:
        chunk = SimpleNamespace(
            content="",
            additional_kwargs={},
            tool_call_chunks=[
                {"index": 0, "id": "call-1", "name": "fs", "args": '{"a":1}'},
            ],
        )
        events = _normalize_chunk(chunk)
        self.assertEqual(len(events), 1)
        evt = events[0]
        self.assertEqual(evt["type"], "tool_delta")
        self.assertEqual(evt["index"], 0)
        self.assertEqual(evt["name"], "fs")
        self.assertEqual(evt["id"], "call-1")
        self.assertEqual(evt["call_id"], "call-1")

    def test_tool_calls_fallback_when_chunks_absent(self) -> None:
        chunk = SimpleNamespace(
            content="",
            additional_kwargs={},
            tool_call_chunks=[],
            tool_calls=[{"id": "call-2", "name": "fs", "args": {"k": "v"}}],
        )
        events = _normalize_chunk(chunk)
        self.assertEqual(len(events), 1)
        evt = events[0]
        self.assertEqual(evt["type"], "tool_delta")
        self.assertEqual(evt["name"], "fs")
        self.assertEqual(evt["id"], "call-2")
        self.assertEqual(evt["call_id"], "call-2")
        self.assertIn("k", evt["args"])


class AbortedDoneFrameWireShapeTest(unittest.TestCase):
    def test_aborted_done_frame_format(self) -> None:
        """前端识别"用户取消"依赖 `data: {"type":"done","reason":"aborted"}\\n\\n`
        的精确字节形态——任何字段名 / 顺序 / 终止符变更都会让 UI 显示
        "正常完成"而非"已取消"。"""
        frame = cancel_state._ABORTED_DONE_FRAME
        self.assertTrue(frame.startswith("data: "))
        self.assertTrue(frame.endswith("\n\n"))
        payload = json.loads(frame[len("data: ") :].strip())
        self.assertEqual(payload, {"type": "done", "reason": "aborted"})


if __name__ == "__main__":
    unittest.main()
