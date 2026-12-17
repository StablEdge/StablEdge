"""重试守卫与限流交接之间的协议（叶子模块，避免 ``llm_retry`` ↔ ``model_failover`` 循环导入）。"""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
from typing import Protocol


class RateLimitAction(Enum):
    """限流失败的处置。"""

    #: 不是限流、或本轮已没有可切换的模型：按常规退避序列重试。
    BACKOFF = "backoff"
    #: 上游给了很短的 Retry-After：在原模型上等 ``delay_seconds`` 后重发一次。
    WAIT = "wait"
    #: 立即放弃原模型，异常原样上抛给 ``invoke_with_failover`` 切兜底。
    SWITCH = "switch"


@dataclass(frozen=True)
class RateLimitVerdict:
    action: RateLimitAction
    delay_seconds: float = 0.0


BACKOFF_VERDICT = RateLimitVerdict(RateLimitAction.BACKOFF)
SWITCH_VERDICT = RateLimitVerdict(RateLimitAction.SWITCH)


class RateLimitPolicy(Protocol):
    async def verdict(self, exc: BaseException) -> RateLimitVerdict: ...
