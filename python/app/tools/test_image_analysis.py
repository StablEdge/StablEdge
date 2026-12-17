"""`image_analysis.py` 用量链路单测。

覆盖两条修复点：

- `usage_from_chat_response`：DAB `/llm/chat` 非流式响应 usage（OpenAI 口径
  + 细分）归一成 `record_call_usage` 形状；缺失 / 全 0 返回 None。
- `_record_and_emit_vision_usage`：vision 调用真实 usage 落 `llm_call_usage`
  对照表（call_kind=vision_tool），并派发只带 ``call_tokens`` 的
  ``usage_update`` 事件（不带 ``context_tokens``，不推占用读数）。
"""

from __future__ import annotations

import asyncio
import unittest
from unittest.mock import AsyncMock, patch

from app.agent.eventbus.testing import failing_bus
from app.config import config
from app.credentials.testing import installed_lease
from app.tools import image_analysis
from app.tools.image_analysis import usage_from_chat_response


class UsageFromChatResponseTests(unittest.TestCase):
    def test_openai_shape_normalized(self) -> None:
        result = {
            "usage": {
                "prompt_tokens": 1200,
                "completion_tokens": 300,
                "cache_read_tokens": 50,
                "reasoning_tokens": 20,
            }
        }
        self.assertEqual(
            usage_from_chat_response(result),
            {
                "input_tokens": 1200,
                "output_tokens": 300,
                "total_tokens": 1500,
                "cache_read_tokens": 50,
                "cache_creation_tokens": 0,
                "reasoning_tokens": 20,
            },
        )

    def test_flags_and_charge_total_are_kept(self) -> None:
        """vision 与主对话共用归一：口径标记与 charge.total_tokens 不丢，call_tokens 不翻倍。"""
        from app.agent.context.tokens import context_tokens_from_usage

        result = {
            "usage": {
                "prompt_tokens": 1200,
                "completion_tokens": 300,
                "cache_read_tokens": 1000,
                "reasoning_tokens": 20,
                "input_tokens_include_cache": True,
            },
            "charge": {"total_tokens": 1500},
        }
        usage = usage_from_chat_response(result)
        assert usage is not None
        self.assertIs(usage["input_tokens_include_cache"], True)
        self.assertEqual(usage["total_tokens"], 1500)
        self.assertEqual(context_tokens_from_usage(usage), 1500)

    def test_input_output_aliases_accepted(self) -> None:
        result = {"usage": {"input_tokens": 10, "output_tokens": 5}}
        usage = usage_from_chat_response(result)
        assert usage is not None
        self.assertEqual(usage["input_tokens"], 10)
        self.assertEqual(usage["output_tokens"], 5)

    def test_missing_usage_returns_none(self) -> None:
        self.assertIsNone(usage_from_chat_response({}))
        self.assertIsNone(usage_from_chat_response({"usage": "bad"}))

    def test_all_zero_returns_none(self) -> None:
        self.assertIsNone(usage_from_chat_response({"usage": {"prompt_tokens": 0, "completion_tokens": 0}}))


class RecordAndEmitVisionUsageTests(unittest.TestCase):
    _USAGE = {
        "input_tokens": 1600,
        "output_tokens": 200,
        "total_tokens": 1800,
        "cache_read_tokens": 0,
        "cache_creation_tokens": 0,
        "reasoning_tokens": 0,
    }

    def test_records_to_audit_table_with_vision_kind(self) -> None:
        with (
            patch.object(image_analysis, "record_call_usage") as mock_record,
            patch.object(image_analysis, "dispatch", new=AsyncMock()),
        ):
            asyncio.run(image_analysis._record_and_emit_vision_usage(self._USAGE, "vision"))

        mock_record.assert_called_once()
        kwargs = mock_record.call_args.kwargs
        self.assertEqual(kwargs["call_kind"], "vision_tool")
        self.assertEqual(kwargs["model_key"], "vision")
        self.assertEqual(kwargs["usage"], self._USAGE)

    def test_records_the_actual_model_key_not_the_alias(self) -> None:
        """设置页配了具体 vision 模型时，对照表要记那个模型而不是路由别名。

        否则所有 vision 调用都归到 "vision" 一个桶，用户无法按模型核对用量。
        """
        with (
            patch.object(image_analysis, "record_call_usage") as mock_record,
            patch.object(image_analysis, "dispatch", new=AsyncMock()),
        ):
            asyncio.run(image_analysis._record_and_emit_vision_usage(self._USAGE, "anthropic/claude-x"))

        self.assertEqual(mock_record.call_args.kwargs["model_key"], "anthropic/claude-x")

    def test_emits_call_tokens_only_event(self) -> None:
        mock_dispatch = AsyncMock()
        with (
            patch.object(image_analysis, "record_call_usage"),
            patch.object(image_analysis, "dispatch", new=mock_dispatch),
        ):
            asyncio.run(image_analysis._record_and_emit_vision_usage(self._USAGE, "vision"))

        mock_dispatch.assert_awaited_once()
        event_name, payload = mock_dispatch.await_args.args
        self.assertEqual(event_name, "usage_update")
        self.assertEqual(payload["call_tokens"], 1800)
        self.assertEqual(payload["model_key"], "vision")
        # vision 是独立一次性上下文，绝不能带 context_tokens 推动占用读数
        self.assertNotIn("context_tokens", payload)

    def test_dispatch_failure_is_swallowed(self) -> None:
        with patch.object(image_analysis, "record_call_usage"), failing_bus():
            asyncio.run(image_analysis._record_and_emit_vision_usage(self._USAGE, "vision"))


class ResolveVisionModelTests(unittest.TestCase):
    """vision 槽解析：缺省回落后端路由别名，**不**回落 agent 槽。"""

    def test_uses_vision_slot_when_set(self) -> None:
        config = {"metadata": {"model_config": {"agent": "a/agent", "vision": "v/vision-pro"}}}
        self.assertEqual(image_analysis._resolve_vision_model(config), "v/vision-pro")

    def test_falls_back_to_routed_alias_not_agent_slot(self) -> None:
        # agent 模型未必支持视觉，回落它会把原本能看图的调用打瞎。
        config = {"metadata": {"model_config": {"agent": "a/text-only"}}}
        self.assertEqual(image_analysis._resolve_vision_model(config), "vision")

    def test_missing_config_falls_back_to_alias(self) -> None:
        self.assertEqual(image_analysis._resolve_vision_model(None), "vision")
        self.assertEqual(image_analysis._resolve_vision_model({}), "vision")

    def test_empty_slot_value_treated_as_unset(self) -> None:
        config = {"metadata": {"model_config": {"vision": ""}}}
        self.assertEqual(image_analysis._resolve_vision_model(config), "vision")


class VisionCacheBoundaryTests(unittest.IsolatedAsyncioTestCase):
    async def test_direct_vision_request_uses_coordinator_metadata(self) -> None:
        captured: dict = {}

        class Response:
            status_code = 200

            def raise_for_status(self) -> None:
                return None

            def json(self) -> dict:
                return {"choices": [{"message": {"content": "vision result"}}]}

        class Client:
            def __init__(self, *args, **kwargs) -> None:
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args) -> None:
                return None

            async def post(self, url, *, json, headers):
                captured.update(url=url, payload=json, headers=headers)
                return Response()

        previous_ttl = config.prompt_cache_ttl
        config.prompt_cache_ttl = "5m"
        try:
            with (
                installed_lease(agent_backend_url="http://dab", token="token"),
                patch("httpx.AsyncClient", Client),
            ):
                result = await image_analysis.call_vision(
                    [{"type": "text", "text": "describe"}],
                    model_key="claude-vision-model",
                )
        finally:
            config.prompt_cache_ttl = previous_ttl

        self.assertEqual(result, "vision result")
        self.assertEqual(captured["payload"]["cache_epoch"], 1)
        self.assertIn(":vision:cache:", captured["payload"]["conversation_id"])
        self.assertEqual(captured["payload"]["context_meta"]["request_role"], "vision")
        self.assertEqual(captured["payload"]["extra"]["purpose"], "vision")
        self.assertEqual(captured["payload"]["extra"]["prompt_cache_ttl"], "5m")


if __name__ == "__main__":
    unittest.main()
