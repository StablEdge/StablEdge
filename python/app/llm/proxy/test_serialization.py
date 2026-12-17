"""P7-6 新增 / P7-7/B5 收敛：`proxy/serialization.py` 集成测试。

LangChain → backend OpenAI-style payload 是 wire 锚点，本套用例只覆盖
`_messages_to_dicts` 的"集成路径"；tool_call 的解析 / 合并 / 归一化等
单元测试已迁到 `test_tool_call.py`（真源在 `proxy/tool_call.py`）。

覆盖矩阵：

- 三种角色（human / assistant / tool）的 role 字段映射；
- `assistant.content` 中 Anthropic 风格 `tool_use` block 在带 `tool_calls`
  时被剔除；
- assistant 带 tool_calls 时强制写入 `reasoning_content`（即使空串）；
- assistant.content 仅含 `tool_use` 时折叠成空串。
"""

import json
import unittest

from app.llm.proxy.context import (
    current_conversation_id,
    current_quota_request_id,
)
from app.llm.proxy.request import _build_request_payload, _request_headers
from app.llm.proxy.serialization import _messages_to_dicts
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage


class MessagesToDictsTests(unittest.TestCase):
    def test_user_assistant_tool_roles(self) -> None:
        msgs = [
            HumanMessage(content="hi"),
            AIMessage(content="hello"),
            ToolMessage(content="done", tool_call_id="x"),
        ]

        dicts = _messages_to_dicts(msgs)

        self.assertEqual([d["role"] for d in dicts], ["user", "assistant", "tool"])
        self.assertEqual(dicts[2]["tool_call_id"], "x")

    def test_tool_call_without_id_is_dropped_not_fabricated(self) -> None:
        """补造 ID（旧实现 uuid4）必然找不到结果 → 上游 400；只能丢弃。"""
        ai = AIMessage(content="")
        ai.tool_calls = [{"id": "", "name": "fs", "args": {}}]

        dicts = _messages_to_dicts([ai])

        self.assertNotIn("tool_calls", dicts[0])

    def test_tool_message_without_id_downgrades_to_user(self) -> None:
        """空 tool_call_id 的 `role=tool` 是非法入站消息（上游 400）。"""
        dicts = _messages_to_dicts([ToolMessage(content="done", tool_call_id="")])

        self.assertEqual(dicts[0]["role"], "user")
        self.assertNotIn("tool_call_id", dicts[0])

    def test_quota_request_id_is_forwarded_to_backend(self) -> None:
        request_id = "d578f96f-f18f-4a02-b39d-e05bdfdbec9a"
        token = current_quota_request_id.set(request_id)
        try:
            payload = _build_request_payload("test-model", [HumanMessage(content="hi")], {}, None)
            again = _build_request_payload("test-model", [HumanMessage(content="hi")], {}, None)
        finally:
            current_quota_request_id.reset(token)
        self.assertEqual(payload["quota_request_id"], request_id)
        # attempt_id 与 quota_request_id 解耦：以其为前缀但每次组包都不同（DAB 用
        # attempt_id 派生 Idempotency-Key，同值重发流式请求必得 409）。
        self.assertTrue(payload["attempt_id"].startswith(f"{request_id}:"))
        self.assertNotEqual(payload["attempt_id"], request_id)
        self.assertNotEqual(payload["attempt_id"], again["attempt_id"])
        self.assertLessEqual(len(payload["attempt_id"]), 128)

    def test_attempt_id_absent_without_quota_request_id(self) -> None:
        payload = _build_request_payload("test-model", [HumanMessage(content="hi")], {}, None)
        self.assertNotIn("quota_request_id", payload)
        self.assertNotIn("attempt_id", payload)

    def test_device_uuid_header_comes_from_the_lease(self) -> None:
        headers = _request_headers("token", "33333333333343338333333333333333")
        self.assertEqual(headers["X-Device-UUID"], "33333333333343338333333333333333")

    def test_unprotected_request_omits_the_header_when_absent(self) -> None:
        self.assertNotIn("X-Device-UUID", _request_headers("token", ""))

    def test_assistant_with_tool_calls_includes_reasoning_content(self) -> None:
        ai = AIMessage(content="thinking")
        ai.tool_calls = [{"id": "x", "name": "fs", "args": {"path": "/a"}}]

        dicts = _messages_to_dicts([ai])

        self.assertEqual(dicts[0]["role"], "assistant")
        self.assertIn("reasoning_content", dicts[0])
        self.assertIn("tool_calls", dicts[0])
        self.assertEqual(dicts[0]["tool_calls"][0]["function"]["name"], "fs")
        self.assertEqual(
            json.loads(dicts[0]["tool_calls"][0]["function"]["arguments"]),
            {"path": "/a"},
        )

    def test_tool_use_block_is_filtered_when_tool_calls_present(self) -> None:
        ai = AIMessage(
            content=[
                {"type": "text", "text": "answer"},
                {"type": "tool_use", "id": "tu_1", "name": "fs"},
            ]
        )
        ai.tool_calls = [{"id": "tu_1", "name": "fs", "args": {}}]

        dicts = _messages_to_dicts([ai])

        self.assertEqual(dicts[0]["content"], "answer")

    def test_assistant_content_collapses_to_empty_string_when_only_tool_use(self) -> None:
        ai = AIMessage(content=[{"type": "tool_use", "id": "tu_1", "name": "fs"}])
        ai.tool_calls = [{"id": "tu_1", "name": "fs", "args": {}}]

        dicts = _messages_to_dicts([ai])

        self.assertEqual(dicts[0]["content"], "")

    def test_assistant_thinking_blocks_are_echoed_back(self) -> None:
        """thinking_blocks 隐藏协议：additional_kwargs 中的块原样回发，
        供 model-hub thinking 协议校验。"""
        blocks = [{"type": "thinking", "thinking": "t", "signature": "s"}]
        ai = AIMessage(content="hi", additional_kwargs={"thinking_blocks": blocks})

        dicts = _messages_to_dicts([ai])

        self.assertEqual(dicts[0]["thinking_blocks"], blocks)

    def test_no_thinking_blocks_key_when_absent(self) -> None:
        ai = AIMessage(content="hi")
        dicts = _messages_to_dicts([ai])
        self.assertNotIn("thinking_blocks", dicts[0])


if __name__ == "__main__":
    unittest.main()
