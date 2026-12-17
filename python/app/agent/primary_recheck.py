"""兜底模型轮内粘滞期间定时回试主模型（Q-158：主模型恢复后自动切回）。

主模型失败、切到兜底模型后，本轮后续的节点调用都从兜底模型开始（轮内粘滞），下一轮才回到主模型。
一轮可能很长：11-13 现场主模型 503 后整整 28 分钟都在兜底模型上，主模型早已恢复也没切回。这里补上回试：

- 粘滞期间每隔 ``PRIMARY_RECHECK_INTERVAL_SECONDS``，下一次节点调用先用主模型发一次；
- 回试只发一次：瞬时错误、限流都不退避重试，立即放弃（``RECHECK_ONCE``）；
- 主模型成功：清掉粘滞，派发 ``model_failover``（reason=``primary_restored``，兜底 → 主模型），本轮后续回到主模型；
- 主模型仍失败：不提示，回到粘滞的兜底模型继续，下次回试再等一个间隔；失败原因是上下文超长时本轮不再回试
  （上下文只增不减，再试也是白试）；
- 升级前的检查点没有回试时间，按「刚切换」处理，从这次起计时。

节点调用之间经 state 传递的只有三项：兜底模型、本轮已失败的模型、下次回试时间（``STATE_FAILOVER_*``）。
"""

from __future__ import annotations

import time
from collections.abc import Mapping
from dataclasses import dataclass, replace
from typing import Any

from app.agent.model_failover import reset_failover_fields
from app.agent.model_failover_constants import (
    PRIMARY_RECHECK_DISABLED,
    PRIMARY_RECHECK_INTERVAL_SECONDS,
    STATE_FAILOVER_MODEL,
    STATE_FAILOVER_RECHECK_AT,
    STATE_FAILOVER_TRIED_MODELS,
)
from app.agent.rate_limit_types import SWITCH_VERDICT, RateLimitVerdict


@dataclass(frozen=True, slots=True)
class TurnFailover:
    """本轮的兜底粘滞状态：节点调用前从 state 读出，调用后按结果写回。"""

    #: 本轮已失败的模型（主模型在内），切换次数上限按它算。
    tried: tuple[str, ...] = ()
    #: 本轮已切到的兜底模型；空表示没切过。
    sticky: str = ""
    #: 下次回试主模型的时间（``time.time()``）；0 表示还没计时，``PRIMARY_RECHECK_DISABLED`` 表示本轮不再回试。
    recheck_at: float = 0.0
    #: 这次节点调用先用主模型发一次。
    recheck_due: bool = False
    #: 回试成功，主模型已恢复：写回时清掉粘滞。
    restored: bool = False

    def after_failed_recheck(self, *, overflow: bool, now: float | None = None) -> TurnFailover:
        """回试失败：回到兜底模型，下次回试再等一个间隔；上下文超长时本轮不再回试。"""
        when = PRIMARY_RECHECK_DISABLED if overflow else _clock(now) + PRIMARY_RECHECK_INTERVAL_SECONDS
        return replace(self, recheck_at=when, recheck_due=False)

    def with_tried(self, failed: list[str]) -> TurnFailover:
        return replace(self, tried=tuple(failed))


class _RecheckOnce:
    """回试主模型的重试策略：可重试的失败（瞬时错误、限流）都不退避，立即交回兜底模型。"""

    async def verdict(self, exc: BaseException) -> RateLimitVerdict:
        del exc  # 不看失败类型：回试只发一次
        return SWITCH_VERDICT


RECHECK_ONCE = _RecheckOnce()


def _clock(now: float | None) -> float:
    return time.time() if now is None else now


def as_turn_failover(value: TurnFailover | list[str] | tuple[str, ...]) -> TurnFailover:
    """兼容只传「本轮已失败的模型」列表的调用方。"""
    return value if isinstance(value, TurnFailover) else TurnFailover(tried=tuple(value))


def turn_model(state: Mapping[str, Any], base_model: str, *, now: float | None = None) -> tuple[str, TurnFailover]:
    """这次节点调用用哪个模型发。

    本轮换过模型时从兜底模型开始（轮内粘滞）；到了回试时间先用主模型发一次。下一轮 invocation 重置后回到主模型。
    """
    sticky = str(state.get(STATE_FAILOVER_MODEL) or "")
    tried = tuple(str(key) for key in state.get(STATE_FAILOVER_TRIED_MODELS) or [] if key)
    recheck_at = float(state.get(STATE_FAILOVER_RECHECK_AT) or 0.0)
    due = bool(sticky) and sticky != base_model and recheck_at > 0 and _clock(now) >= recheck_at
    turn = TurnFailover(tried=tried, sticky=sticky, recheck_at=recheck_at, recheck_due=due)
    return (base_model if due else sticky or base_model), turn


def sticky_failover_fields(
    base_model: str,
    effective_model: str,
    turn: TurnFailover | list[str],
    *,
    now: float | None = None,
) -> dict[str, Any]:
    """节点调用后写回 state 的粘滞字段。

    主模型回试成功时清掉粘滞；本轮没换过模型、或到了回试时间却没回试（续写父请求的 fork 不做切换）时不写；
    刚换到（另一个）兜底模型、或旧检查点还没计时时，从现在起计回试时间；其余沿用 *turn* 里的回试时间
    （回试失败时已推迟；本轮已停止回试的保持停止）。
    """
    state = as_turn_failover(turn)
    if state.restored:
        return reset_failover_fields()
    if state.recheck_due or (effective_model == base_model and not state.tried):
        return {}
    keep = state.recheck_at == PRIMARY_RECHECK_DISABLED or (effective_model == state.sticky and state.recheck_at != 0)
    recheck_at = state.recheck_at if keep else _clock(now) + PRIMARY_RECHECK_INTERVAL_SECONDS
    return {
        STATE_FAILOVER_MODEL: effective_model,
        STATE_FAILOVER_TRIED_MODELS: list(state.tried),
        STATE_FAILOVER_RECHECK_AT: recheck_at,
    }
