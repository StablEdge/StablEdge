"""`BackendProxyChatModel._stream` 回退收敛单测（长任务贯通 P0-B）。

收敛规则：
  * 起流后失败（已 yield 过 chunk）→ 直接上抛，**不**降级 non-stream；
  * 首帧前失败且为流式通道故障（无 HTTP 状态 / 结构化错误）→ 降级一次 `_generate`；
  * 首帧前已拿到明确 HTTP 状态或结构化错误 → 直接上抛（端到端计数见 `test_stream_fallback.py`）。
"""

from __future__ import annotations

import asyncio
import unittest
from collections.abc import AsyncIterator, Iterator
from unittest.mock import AsyncMock, patch

from app.credentials import DabRequestContext
from app.credentials.testing import installed_lease, make_lease
from app.llm.proxy.errors import BackendProxyHttpError, UpstreamErrorInfo
from app.llm.proxy.model import BackendProxyChatModel
from app.llm.proxy.tool_schema import InvalidToolSchemaError
from app.primitives.messages import AIMessage, AIMessageChunk, HumanMessage
from app.primitives.outputs import ChatGeneration, ChatGenerationChunk, ChatResult

_MSGS = [HumanMessage(content="hi")]


def _cache_conflict() -> BackendProxyHttpError:
    return BackendProxyHttpError(
        UpstreamErrorInfo(
            status=409,
            category="dab_prompt_cache_conflict",
            detail="historical cache prefix changed",
        )
    )


def _leak_guard_error() -> BackendProxyHttpError:
    return BackendProxyHttpError(
        UpstreamErrorInfo(
            status=500,
            category="protected_content_leak",
            detail="LeakGuard blocked protected content",
            code="SKILL_PROTECTED_CONTENT_LEAK",
            retryable=False,
        )
    )


def _desktop_token_expired() -> BackendProxyHttpError:
    return BackendProxyHttpError(
        UpstreamErrorInfo(
            status=401,
            category="upstream_http_error",
            detail="desktop token expired",
            code="DESKTOP_TOKEN_EXPIRED",
        )
    )


def _desktop_token_invalid() -> BackendProxyHttpError:
    return BackendProxyHttpError(
        UpstreamErrorInfo(
            status=401,
            category="upstream_http_error",
            detail="signature mismatch",
            code="DESKTOP_TOKEN_INVALID",
        )
    )


def _chunk(text: str) -> ChatGenerationChunk:
    return ChatGenerationChunk(message=AIMessageChunk(content=text))


def _ctx(lease) -> DabRequestContext:
    return DabRequestContext(lease=lease, api_base="http://dab.test/api/v1/desktop-agent")


class StreamFallbackTests(unittest.TestCase):
    def setUp(self) -> None:
        self.model = BackendProxyChatModel(model_key="test-model")

    def test_no_fallback_after_first_chunk(self) -> None:
        def fake_impl(*_a, **_k) -> Iterator[ChatGenerationChunk]:
            yield _chunk("partial")
            raise RuntimeError("mid-stream boom")

        with (
            patch.object(BackendProxyChatModel, "_stream_impl", fake_impl),
            patch.object(BackendProxyChatModel, "_generate") as gen,
        ):
            collected: list[str] = []
            with self.assertRaisesRegex(RuntimeError, "mid-stream boom"):
                for chunk in self.model._stream(_MSGS):
                    collected.append(str(chunk.message.content))
            self.assertEqual(collected, ["partial"])
            gen.assert_not_called()

    def test_fallback_before_first_chunk(self) -> None:
        def fake_impl(*_a, **_k) -> Iterator[ChatGenerationChunk]:
            raise RuntimeError("connect blip")
            yield  # pragma: no cover - generator marker

        fallback = ChatResult(generations=[ChatGeneration(message=AIMessage(content="fallback-body"))])
        with (
            patch.object(BackendProxyChatModel, "_stream_impl", fake_impl),
            patch.object(BackendProxyChatModel, "_generate", return_value=fallback) as gen,
        ):
            collected = [str(c.message.content) for c in self.model._stream(_MSGS)]
            self.assertEqual(collected, ["fallback-body"])
            gen.assert_called_once()

    def test_no_fallback_for_non_retryable_before_first_chunk(self) -> None:
        def fake_impl(*_a, **_k) -> Iterator[ChatGenerationChunk]:
            raise RuntimeError("Backend LLM HTTP 401: unauthorized")
            yield  # pragma: no cover - generator marker

        with (
            patch.object(BackendProxyChatModel, "_stream_impl", fake_impl),
            patch.object(BackendProxyChatModel, "_generate") as gen,
        ):
            with self.assertRaisesRegex(RuntimeError, "HTTP 401"):
                list(self.model._stream(_MSGS))
            gen.assert_not_called()

    def test_409_never_falls_back_or_sends_second_request(self) -> None:
        def fake_impl(*_a, **_k) -> Iterator[ChatGenerationChunk]:
            raise _cache_conflict()
            yield  # pragma: no cover

        with (
            patch.object(BackendProxyChatModel, "_stream_impl", fake_impl),
            patch.object(BackendProxyChatModel, "_generate") as gen,
        ):
            with self.assertRaises(BackendProxyHttpError):
                list(self.model._stream(_MSGS))
            gen.assert_not_called()

    def test_leak_guard_never_retries_without_protected_refs(self) -> None:
        def fake_impl(*_a, **_k) -> Iterator[ChatGenerationChunk]:
            raise _leak_guard_error()
            yield  # pragma: no cover

        with (
            patch.object(BackendProxyChatModel, "_stream_impl", fake_impl),
            patch.object(BackendProxyChatModel, "_generate") as gen,
        ):
            with self.assertRaisesRegex(BackendProxyHttpError, "LeakGuard"):
                list(self.model._stream(_MSGS))
            gen.assert_not_called()

    def test_invalid_tool_schema_never_falls_back(self) -> None:
        def fake_impl(*_a, **_k) -> Iterator[ChatGenerationChunk]:
            raise InvalidToolSchemaError("invalid tool schema")
            yield  # pragma: no cover

        with (
            patch.object(BackendProxyChatModel, "_stream_impl", fake_impl),
            patch.object(BackendProxyChatModel, "_generate") as gen,
        ):
            with self.assertRaises(InvalidToolSchemaError):
                list(self.model._stream(_MSGS))
            gen.assert_not_called()


class AStreamFallbackTests(unittest.TestCase):
    """`BackendProxyChatModel._astream` 必须复用与 `_stream` 相同的回退收敛
    规则——异步路径是 sidecar 实际跑的取消可中断路径，行为不能漂移。"""

    def setUp(self) -> None:
        self.model = BackendProxyChatModel(model_key="test-model")
        # `_astream` 现在会在建流前申请凭据租约；装一份长期有效的，让缓存命中，
        # 测试关注的仍然只有回退与重试的收敛规则。
        lease = installed_lease(agent_backend_url="http://dab.test")
        lease.__enter__()
        self.addCleanup(lease.__exit__, None, None, None)

    async def _collect(self) -> list[str]:
        return [str(c.message.content) async for c in self.model._astream(_MSGS)]

    def test_no_fallback_after_first_chunk(self) -> None:
        async def fake_impl(*_a, **_k) -> AsyncIterator[ChatGenerationChunk]:
            yield _chunk("partial")
            raise RuntimeError("mid-stream boom")

        with (
            patch.object(BackendProxyChatModel, "_astream_impl", fake_impl),
            patch.object(BackendProxyChatModel, "_agenerate", new_callable=AsyncMock) as gen,
        ):
            collected: list[str] = []

            async def _run() -> None:
                async for chunk in self.model._astream(_MSGS):
                    collected.append(str(chunk.message.content))

            with self.assertRaisesRegex(RuntimeError, "mid-stream boom"):
                asyncio.run(_run())
            self.assertEqual(collected, ["partial"])
            gen.assert_not_called()

    def test_fallback_before_first_chunk(self) -> None:
        async def fake_impl(*_a, **_k) -> AsyncIterator[ChatGenerationChunk]:
            raise RuntimeError("connect blip")
            yield  # pragma: no cover - generator marker

        fallback = ChatResult(generations=[ChatGeneration(message=AIMessage(content="fallback-body"))])
        with (
            patch.object(BackendProxyChatModel, "_astream_impl", fake_impl),
            patch.object(BackendProxyChatModel, "_agenerate", new_callable=AsyncMock, return_value=fallback) as gen,
        ):
            collected = asyncio.run(self._collect())
            self.assertEqual(collected, ["fallback-body"])
            gen.assert_awaited_once()

    def test_no_fallback_for_non_retryable_before_first_chunk(self) -> None:
        async def fake_impl(*_a, **_k) -> AsyncIterator[ChatGenerationChunk]:
            raise RuntimeError("Backend LLM HTTP 401: unauthorized")
            yield  # pragma: no cover - generator marker

        with (
            patch.object(BackendProxyChatModel, "_astream_impl", fake_impl),
            patch.object(BackendProxyChatModel, "_agenerate", new_callable=AsyncMock) as gen,
        ):
            with self.assertRaisesRegex(RuntimeError, "HTTP 401"):
                asyncio.run(self._collect())
            gen.assert_not_called()

    def test_409_never_falls_back_or_sends_second_request(self) -> None:
        async def fake_impl(*_a, **_k) -> AsyncIterator[ChatGenerationChunk]:
            raise _cache_conflict()
            yield  # pragma: no cover

        with (
            patch.object(BackendProxyChatModel, "_astream_impl", fake_impl),
            patch.object(BackendProxyChatModel, "_agenerate", new_callable=AsyncMock) as gen,
        ):
            with self.assertRaises(BackendProxyHttpError):
                asyncio.run(self._collect())
            gen.assert_not_called()

    def test_leak_guard_never_retries_without_protected_refs(self) -> None:
        async def fake_impl(*_a, **_k) -> AsyncIterator[ChatGenerationChunk]:
            raise _leak_guard_error()
            yield  # pragma: no cover

        with (
            patch.object(BackendProxyChatModel, "_astream_impl", fake_impl),
            patch.object(BackendProxyChatModel, "_agenerate", new_callable=AsyncMock) as gen,
        ):
            with self.assertRaisesRegex(BackendProxyHttpError, "LeakGuard"):
                asyncio.run(self._collect())
            gen.assert_not_called()

    def test_invalid_tool_schema_never_falls_back(self) -> None:
        async def fake_impl(*_a, **_k) -> AsyncIterator[ChatGenerationChunk]:
            raise InvalidToolSchemaError("invalid tool schema")
            yield  # pragma: no cover

        with (
            patch.object(BackendProxyChatModel, "_astream_impl", fake_impl),
            patch.object(BackendProxyChatModel, "_agenerate", new_callable=AsyncMock) as gen,
        ):
            with self.assertRaises(InvalidToolSchemaError):
                asyncio.run(self._collect())
            gen.assert_not_called()


class CredentialRecoveryTests(unittest.TestCase):
    """首帧前桌面 JWT 到期的自动恢复。

    这是"根治流式 401"的用户可见部分：token 刚好在建流瞬间到期时，用户不该看到报错，
    但恢复必须严格限定在**首帧前**且**仅一次**，否则会重复计费、重复执行工具。
    """

    def setUp(self) -> None:
        self.model = BackendProxyChatModel(model_key="test-model")
        lease = installed_lease(agent_backend_url="http://dab.test", generation=3)
        lease.__enter__()
        self.addCleanup(lease.__exit__, None, None, None)

    async def _collect(self) -> list[str]:
        return [str(c.message.content) async for c in self.model._astream(_MSGS)]

    def test_expired_token_before_first_chunk_retries_once_with_a_newer_lease(self) -> None:
        seen_tokens: list[str] = []

        async def fake_impl(_self, *_a, lease=None, **_k) -> AsyncIterator[ChatGenerationChunk]:
            seen_tokens.append(lease.lease.token)
            if len(seen_tokens) == 1:
                raise _desktop_token_expired()
            yield _chunk("recovered")

        stale = _ctx(make_lease(agent_backend_url="http://dab.test", token="stale", generation=3))
        renewed = _ctx(make_lease(agent_backend_url="http://dab.test", token="fresh", generation=4))
        with (
            patch.object(BackendProxyChatModel, "_astream_impl", fake_impl),
            patch.object(BackendProxyChatModel, "_agenerate", new_callable=AsyncMock) as gen,
            patch(
                "app.llm.proxy.model.dab_context",
                new_callable=AsyncMock,
                side_effect=[stale, renewed],
            ),
        ):
            self.assertEqual(asyncio.run(self._collect()), ["recovered"])
            self.assertEqual(seen_tokens, ["stale", "fresh"])
            # 恢复走的是流式重试，绝不能顺带降级成非流式。
            gen.assert_not_called()

    def test_expired_token_after_first_chunk_is_never_retried(self) -> None:
        attempts = 0

        async def fake_impl(_self, *_a, **_k) -> AsyncIterator[ChatGenerationChunk]:
            nonlocal attempts
            attempts += 1
            yield _chunk("partial")
            raise _desktop_token_expired()

        with (
            patch.object(BackendProxyChatModel, "_astream_impl", fake_impl),
            patch.object(BackendProxyChatModel, "_agenerate", new_callable=AsyncMock) as gen,
        ):
            collected: list[str] = []

            async def _run() -> None:
                async for chunk in self.model._astream(_MSGS):
                    collected.append(str(chunk.message.content))

            with self.assertRaises(BackendProxyHttpError):
                asyncio.run(_run())
            self.assertEqual(collected, ["partial"])
            self.assertEqual(attempts, 1)
            gen.assert_not_called()

    def test_invalid_token_is_not_locally_fixable_and_never_retried(self) -> None:
        attempts = 0

        async def fake_impl(_self, *_a, **_k) -> AsyncIterator[ChatGenerationChunk]:
            nonlocal attempts
            attempts += 1
            raise _desktop_token_invalid()
            yield  # pragma: no cover

        with (
            patch.object(BackendProxyChatModel, "_astream_impl", fake_impl),
            patch.object(BackendProxyChatModel, "_agenerate", new_callable=AsyncMock) as gen,
        ):
            with self.assertRaises(BackendProxyHttpError):
                asyncio.run(self._collect())
            self.assertEqual(attempts, 1)
            gen.assert_not_called()

    def test_recovery_retries_at_most_once(self) -> None:
        attempts = 0

        async def fake_impl(_self, *_a, **_k) -> AsyncIterator[ChatGenerationChunk]:
            nonlocal attempts
            attempts += 1
            raise _desktop_token_expired()
            yield  # pragma: no cover

        renewed = _ctx(make_lease(agent_backend_url="http://dab.test", token="fresh", generation=4))
        with (
            patch.object(BackendProxyChatModel, "_astream_impl", fake_impl),
            patch.object(BackendProxyChatModel, "_agenerate", new_callable=AsyncMock) as gen,
            patch("app.llm.proxy.model.dab_context", new_callable=AsyncMock, return_value=renewed),
        ):
            with self.assertRaises(BackendProxyHttpError):
                asyncio.run(self._collect())
            # 一次原始尝试 + 一次恢复重试，到此为止。
            self.assertEqual(attempts, 2)
            # 恢复失败后不再降级到非流式——那只会用同样的凭据再撞一次。
            gen.assert_not_called()


if __name__ == "__main__":
    unittest.main()
