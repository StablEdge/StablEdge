"""本地核心标了 `internal_retried` 的失败：每次调用只多扣一次重试预算（StablEdge Me，v0.2 §2.2）。"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from app.agent import llm_retry
from app.agent.constants import RETRY_SOURCE_AGENT
from app.agent.llm_retry import ainvoke_with_retry
from app.llm.core.errors import mark_internal_retried
from app.llm.proxy.errors import BackendProxyHttpError, UpstreamErrorInfo


def _overloaded(*, internal_retried: bool) -> BackendProxyHttpError:
    exc = BackendProxyHttpError(
        UpstreamErrorInfo(
            status=503,
            category="upstream_http_error",
            detail="PROVIDER_OVERLOADED",
            code="PROVIDER_OVERLOADED",
            retryable=True,
        )
    )
    mark_internal_retried(exc, {"internal_retried": internal_retried})
    return exc


class TestInternalRetried(unittest.IsolatedAsyncioTestCase):
    async def _attempts(self, *errors: BaseException, backoff: tuple[float, ...]) -> int:
        invoke = AsyncMock(side_effect=[*errors, "ok"])
        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()),
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()),
        ):
            try:
                await ainvoke_with_retry(invoke, source=RETRY_SOURCE_AGENT, backoff=backoff)
            except BackendProxyHttpError:
                pass
        return invoke.await_count

    async def test_internal_retry_consumes_one_budget_slot(self) -> None:
        # 预算 2 次：第一次失败核心已在内部重试过 → 只剩 1 次，第二次失败即上抛。
        attempts = await self._attempts(
            _overloaded(internal_retried=True), _overloaded(internal_retried=False), backoff=(0, 0)
        )
        self.assertEqual(attempts, 2)

    async def test_internal_retry_is_charged_only_once_per_call(self) -> None:
        errors = [_overloaded(internal_retried=True) for _ in range(3)]
        # 预算 3 次：只扣一次 → 还能重试 2 次，第 3 次失败上抛（3 次调用）。
        self.assertEqual(await self._attempts(*errors, backoff=(0, 0, 0)), 3)

    async def test_without_flag_budget_is_unchanged(self) -> None:
        attempts = await self._attempts(_overloaded(internal_retried=False), backoff=(0,))
        self.assertEqual(attempts, 2)
