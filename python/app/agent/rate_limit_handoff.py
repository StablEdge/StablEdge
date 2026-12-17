"""带兜底切换的主请求遇限流（429 / 限流稳定码）时的处置：短等一次或立即切换。

10-29 联调实测：429 先按 2/8/30 退避重发 3 次（约 40s）才切到兜底模型，而限流
在短时间内几乎不会自己恢复。现在的规则：

- 上游给了不超过 ``RATE_LIMIT_MAX_HONORED_RETRY_AFTER_SECONDS`` 的 Retry-After：
  在原模型上等这么久重发一次（每个模型最多 ``RATE_LIMIT_MAX_WAITS_PER_MODEL`` 次）；
- 否则立即上抛，由 ``invoke_with_failover`` 切到兜底模型；
- 本轮已经没有可切换的候选（兜底链与随机池都空、或已达每轮切换上限）时，退回常规
  退避——宁可等，也不直接报错。候选判断复用 ``FailoverProbe``，与切换循环同一套规则。

只用于 ``invoke_with_failover`` 包裹的主请求；compact / harness / plan 等没有兜底切换的
调用方不传这个策略，行为不变。
"""

from __future__ import annotations

from app.agent.model_failover import FailoverProbe, classify_failover_reason
from app.agent.model_failover_constants import (
    FAILOVER_REASON_RATE_LIMITED,
    RATE_LIMIT_MAX_HONORED_RETRY_AFTER_SECONDS,
    RATE_LIMIT_MAX_WAITS_PER_MODEL,
)
from app.agent.rate_limit_types import (
    BACKOFF_VERDICT,
    SWITCH_VERDICT,
    RateLimitAction,
    RateLimitVerdict,
)
from app.llm.proxy.errors import BackendProxyHttpError


def retry_after_hint(exc: BaseException) -> float | None:
    """异常链上第一处结构化错误携带的 Retry-After 秒数。"""
    current: BaseException | None = exc
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, BackendProxyHttpError):
            return current.info.retry_after_seconds
        current = current.__cause__ or current.__context__
    return None


class RateLimitHandoff:
    """一个模型的一次主请求内的限流处置；换模型时新建一个。"""

    def __init__(self, probe: FailoverProbe) -> None:
        self._probe = probe
        self._waits = 0

    async def verdict(self, exc: BaseException) -> RateLimitVerdict:
        if classify_failover_reason(exc) != FAILOVER_REASON_RATE_LIMITED:
            return BACKOFF_VERDICT
        if not await self._probe.can_switch(FAILOVER_REASON_RATE_LIMITED):
            return BACKOFF_VERDICT
        hint = retry_after_hint(exc)
        if (
            hint is not None
            and hint <= RATE_LIMIT_MAX_HONORED_RETRY_AFTER_SECONDS
            and self._waits < RATE_LIMIT_MAX_WAITS_PER_MODEL
        ):
            self._waits += 1
            return RateLimitVerdict(RateLimitAction.WAIT, hint)
        return SWITCH_VERDICT
