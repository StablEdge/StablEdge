"""Tests for the conservative compaction-failure path.

Locks the new contract: when the summarizer LLM call fails, compaction must
NOT fabricate a crude summary that replaces history (the old "amnesia" bug).
Instead it returns the real (microcompacted) recent history.
"""

from __future__ import annotations

import asyncio
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from app.agent import llm_retry as llm_retry_mod
from app.agent.context import compact as compact_mod
from app.agent.context.compact import build_post_compact_messages, compact_conversation
from app.agent.eventbus.scope import hidden_now
from app.llm.proxy.context import current_cache_epoch, current_conversation_id
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage


class _FailingLLM:
    async def ainvoke(self, _messages, config=None):
        raise RuntimeError("backend 429 rate limited")


class _FailingEngine:
    async def get_model(self, _model_id):
        return _FailingLLM()


class _OkLLM:
    async def ainvoke(self, _messages, config=None):
        return AIMessage(content="<handoff_state>\n1. User Goal: ship it\n</handoff_state>")


class _OkEngine:
    async def get_model(self, _model_id):
        return _OkLLM()


class _ContextRecordingLLM:
    def __init__(self) -> None:
        self.conversation_id = None
        self.cache_epoch = 0
        self.config = None
        self.hidden = False

    async def ainvoke(self, _messages, config=None):
        self.config = config
        self.hidden = hidden_now()
        self.conversation_id = current_conversation_id.get()
        self.cache_epoch = current_cache_epoch.get()
        return AIMessage(content="<handoff_state>\n1. User Goal: isolated\n</handoff_state>")


class _ContextRecordingEngine:
    def __init__(self) -> None:
        self.llm = _ContextRecordingLLM()

    async def get_model(self, _model_id):
        return self.llm


def _history() -> list:
    msgs: list = [
        HumanMessage(content="请帮我修复登录 bug"),
        AIMessage(content="", tool_calls=[{"name": "grep", "args": {"mode": "files"}, "id": "c1"}]),
        ToolMessage(content="z" * 200_000, tool_call_id="c1"),
    ]
    # Padding so the oversized tool result falls outside the protected recent
    # window and is eligible for microcompaction dehydration.
    for i in range(8):
        msgs.append(AIMessage(content=f"step {i}"))
    msgs.append(HumanMessage(content="继续修复"))
    return msgs


class CompactFailureTests(unittest.TestCase):
    def test_failure_preserves_real_history_not_fallback(self) -> None:
        messages = _history()
        result = asyncio.run(
            compact_conversation(
                messages,
                _FailingEngine(),
                state={},
                model_id="test-model",
                context_window=200_000,
            )
        )

        self.assertTrue(result.failed)
        self.assertIn("429", result.failure_reason)
        self.assertTrue(result.conservative_messages)

        post = build_post_compact_messages(result)
        joined = "\n".join(m.content if isinstance(m.content, str) else str(m.content) for m in post)
        # Real user intent survives; crude fallback marker must NOT appear.
        self.assertIn("继续修复", joined)
        self.assertNotIn("Compaction LLM call failed", joined)
        self.assertNotIn("[COMPACT_BOUNDARY]", joined)

    def test_failure_dehydrates_oversized_tool_result(self) -> None:
        messages = _history()
        result = asyncio.run(
            compact_conversation(
                messages,
                _FailingEngine(),
                state={},
                model_id="test-model",
                context_window=200_000,
            )
        )
        post = build_post_compact_messages(result)
        tool_msgs = [m for m in post if isinstance(m, ToolMessage)]
        # If the big tool message survived the budget trim, it must be dehydrated.
        for tm in tool_msgs:
            self.assertLess(len(tm.content), 200_000)

    def test_failure_count_comes_from_session_state_not_module_global(self) -> None:
        # 失败次数按会话计（state.compact_failure_count），模块级计数已删除，两个会话不会串扰。
        self.assertFalse(hasattr(compact_mod, "_consecutive_failures"))
        for prior in (0, 2):
            with patch.object(compact_mod, "record_compaction") as record:
                result = asyncio.run(
                    compact_conversation(
                        _history(),
                        _FailingEngine(),
                        state={"compact_failure_count": prior},
                        model_id="test-model",
                        context_window=200_000,
                    )
                )
            self.assertTrue(result.failed)
            self.assertEqual(record.call_args.kwargs["diagnostics"]["consecutive_failures"], prior + 1)

    def test_success_starts_with_summary_without_boundary(self) -> None:
        result = asyncio.run(
            compact_conversation(
                _history(),
                _OkEngine(),
                state={"compact_failure_count": 2},
                model_id="test-model",
                context_window=200_000,
            )
        )
        self.assertFalse(result.failed)
        post = build_post_compact_messages(result)
        joined = "\n".join(m.content if isinstance(m.content, str) else str(m.content) for m in post)
        # 方案甲：分界标记不发给模型，首条就是摘要（与前端重建一致）。
        self.assertNotIn("[COMPACT_BOUNDARY]", joined)
        self.assertIsInstance(post[0], HumanMessage)
        self.assertIn("ship it", joined)

    def test_summary_request_uses_isolated_conversation_and_next_epoch(self) -> None:
        engine = _ContextRecordingEngine()
        conversation_token = current_conversation_id.set("thread-1")
        epoch_token = current_cache_epoch.set(7)
        try:
            result = asyncio.run(
                compact_conversation(
                    _history(),
                    engine,
                    state={},
                    model_id="test-model",
                    context_window=200_000,
                )
            )
            self.assertFalse(result.failed)
            self.assertTrue(engine.llm.conversation_id.startswith("thread-1:compact:cache:"))
            self.assertEqual(engine.llm.cache_epoch, 1)
            # 摘要请求要在隐藏 scope 里发，流翻译层才不会把摘要明文当正文外发。
            self.assertTrue(engine.llm.hidden)
            self.assertEqual(current_conversation_id.get(), "thread-1")
            self.assertEqual(current_cache_epoch.get(), 7)
        finally:
            current_cache_epoch.reset(epoch_token)
            current_conversation_id.reset(conversation_token)

    def test_provider_context_count_is_preserved_without_auditing_summary_body(self) -> None:
        with patch.object(compact_mod, "record_compaction") as record:
            result = asyncio.run(
                compact_conversation(
                    _history(),
                    _OkEngine(),
                    state={},
                    model_id="test-model",
                    context_window=300_000,
                    context_tokens_before=260_645,
                )
            )

        self.assertEqual(result.tokens_before, 260_645)
        audit = record.call_args.kwargs
        self.assertEqual(audit["tokens_before"], 260_645)
        self.assertEqual(audit["summary_text"], "")
        self.assertGreater(audit["diagnostics"]["summary_chars"], 0)
        self.assertEqual(len(audit["diagnostics"]["summary_sha256"]), 64)


class _TimeoutOnceLLM:
    """首次 ReadTimeout（瞬时错误），第二次成功——验证守护重试挽救压缩。"""

    def __init__(self) -> None:
        self.calls = 0

    async def ainvoke(self, _messages, config=None):
        self.calls += 1
        if self.calls == 1:
            raise httpx.ReadTimeout("read timed out")
        return AIMessage(content="<handoff_state>\n1. User Goal: recovered\n</handoff_state>")


class _TimeoutOnceEngine:
    def __init__(self) -> None:
        self.llm = _TimeoutOnceLLM()

    async def get_model(self, _model_id):
        return self.llm


class CompactRetryGuardTests(unittest.TestCase):
    """压缩调用接入守护重试器（问题 2）：瞬时错误不再一次失败就「失忆」。"""

    def test_transient_timeout_is_retried_and_compaction_succeeds(self) -> None:
        engine = _TimeoutOnceEngine()
        with patch.object(llm_retry_mod.asyncio, "sleep", new=AsyncMock()):
            result = asyncio.run(
                compact_conversation(_history(), engine, state={}, model_id="test-model", context_window=200_000)
            )
        self.assertFalse(result.failed)
        self.assertEqual(engine.llm.calls, 2)
        self.assertIn("recovered", result.summary_text)


if __name__ == "__main__":
    unittest.main()
