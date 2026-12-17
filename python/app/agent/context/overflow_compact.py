"""上下文真超长时先压缩、再用原模型重试一次（C）。

触发：主模型调用失败、异常链上第一处 ``BackendProxyHttpError`` 的码属于 ``CONTEXT_OVERFLOW_CODES``
（被网关压成参数错误的超长已在 ``context_overflow.normalize_context_overflow`` 改判成超长码）。只看码，不看文案。

流程（主流程只在 agent_node 末尾包一层，见 ``nodes/agent_node_overflow``）：

1. ``compact_on_overflow`` 包住兜底切换循环里的单次调用。本轮这个模型还没为超长压过时，记账并抛
   ``OverflowCompactRequested``；它在 ``classify_failover_reason`` 里不算可切换的失败，所以不会先换模型。
   最新一条用户输入加其后的工具结果本身就超过目标窗口时，压缩也救不了，不拦，直接交给兜底切换。
2. 节点外层接住后，把 ``OverflowPlan`` 放进 state 副本重跑一次节点：``_maybe_compact`` 按计划里的窗口强制同步压缩，
   压缩事件、换 epoch、补发 head 都走原来的路径。
3. 压缩失败（抛错，或摘要请求失败只剩保守裁剪）时抛 ``OverflowCompactFailed``；节点外层记告警、发压缩失败事件，
   用原 state 带「不压缩」计划再跑一次：账上已有这个模型，超长照常交给兜底切换（只挑窗口更大的模型）。
4. 重跑里同一个模型再超长时，账上已有，同样交给兜底切换。

压缩目标：MH 报错里上游自己写的窗口（``upstream_context_window_tokens``，可选）优先，其次 MH 登记的窗口
（``context_window_tokens``），都没有用当前模型档案的窗口，再没有按 ``DEFAULT_CONTEXT_WINDOW``。
上游给出的真实窗口记进 ``autocompact`` 的已知窗口，之后的自动压缩按它算，不再等到撞墙。

续写主对话的 fork 请求（``invoke_main_call`` 的 failover=False 分支）和回试主模型都不经过这里。
"""

from __future__ import annotations

import dataclasses
import logging
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any, Final, TypeVar
from uuid import uuid4

from app.agent.context.autocompact import known_context_window, remember_context_window
from app.agent.context.config import MAX_CONSECUTIVE_COMPACT_FAILURES
from app.agent.context.tokens import token_count_with_estimation
from app.agent.model_failover_constants import CONTEXT_OVERFLOW_CODES
from app.llm.proxy.errors import BackendProxyHttpError
from app.llm.proxy.upstream_error import UPSTREAM_ERROR_CONTEXT_WINDOW_TOKENS, UPSTREAM_ERROR_UPSTREAM_WINDOW_TOKENS
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from app.runtime.context import current_thread_id, current_turn_id

logger = logging.getLogger(__name__)

T = TypeVar("T")

#: 重跑节点时放进 state 副本的键（不进 graph state，节点返回的 update 里没有它）。
OVERFLOW_COMPACT_STATE_KEY: Final = "overflow_compact"
#: 记账最多保留的轮数（按轮 id；进程内）。
_LEDGER_MAX_TURNS: Final = 256
#: 没有轮 id 时的记账范围（一次节点调用），由 ``overflow_scope`` 设置。
_fallback_scope: ContextVar[str | None] = ContextVar("overflow_compact_scope", default=None)


@dataclass(frozen=True)
class OverflowPlan:
    model_id: str
    context_window: int
    #: False = 压缩已失败，这次不压，只跑到兜底切换（``OverflowCompactFailed``）。
    compact: bool = True


class OverflowCompactRequested(Exception):  # noqa: N818 - 不是错误，是请节点外层压缩后重跑的信号
    """请节点外层压缩后重跑。文案里不能带超长关键词，否则文本兜底会把它当成超长去换模型。"""

    def __init__(self, plan: OverflowPlan) -> None:
        super().__init__(f"compaction requested before retrying {plan.model_id}")
        self.plan = plan


class OverflowCompactFailed(Exception):
    """超长重跑里的强制压缩失败；节点外层改用原 state 进入兜底切换。"""

    def __init__(self, plan: OverflowPlan, reason: str) -> None:
        super().__init__(f"compaction for {plan.model_id} failed: {reason}")
        self.plan = plan
        self.reason = reason


class _Ledger:
    """每轮每个模型最多为超长压一次。

    键是「对话 + 轮 id」。轮 id 来自请求里的 ``assistant_turn_id``，它是可选的（``AgentStreamRequest``）；
    没有时退到本次节点调用（``overflow_scope``），即每次节点调用每个模型最多压一次，不会变成整个对话只压一次。
    """

    def __init__(self) -> None:
        self._turns: OrderedDict[str, set[str]] = OrderedDict()

    @staticmethod
    def _turn() -> str:
        return f"{current_thread_id.get() or ''}:{current_turn_id.get() or _fallback_scope.get() or ''}"

    def claim(self, model_id: str) -> bool:
        """本轮这个模型还没压过就记上并返回 True。"""
        turn = self._turn()
        models = self._turns.setdefault(turn, set())
        self._turns.move_to_end(turn)
        while len(self._turns) > _LEDGER_MAX_TURNS:
            self._turns.popitem(last=False)
        if model_id in models:
            return False
        models.add(model_id)
        return True

    def clear(self) -> None:
        self._turns.clear()


overflow_ledger = _Ledger()


@contextmanager
def overflow_scope() -> Iterator[None]:
    """节点外层调用：没有轮 id 时给这次节点调用一个记账范围。"""
    token = _fallback_scope.set(None if current_turn_id.get() else uuid4().hex)
    try:
        yield
    finally:
        _fallback_scope.reset(token)


def _overflow_envelope(exc: BaseException) -> BackendProxyHttpError | None:
    current: BaseException | None = exc
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, BackendProxyHttpError):
            return current if (current.info.code or "").upper() in CONTEXT_OVERFLOW_CODES else None
        current = current.__cause__ or current.__context__
    return None


def _positive(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def latest_input(messages: Sequence[BaseMessage]) -> list[BaseMessage]:
    """压缩压不掉的部分：最后一条用户输入，加最后一条 AI 消息之后的工具结果。"""
    last_ai = max((i for i, m in enumerate(messages) if isinstance(m, AIMessage)), default=-1)
    human = next((m for m in reversed(messages) if isinstance(m, HumanMessage)), None)
    tools = [m for m in messages[last_ai + 1 :] if isinstance(m, ToolMessage)]
    return ([human] if human is not None else []) + tools


async def plan_for_overflow(
    exc: BaseException,
    model_id: str,
    window_of: Callable[[str], Awaitable[int]],
    messages: Sequence[BaseMessage] = (),
) -> OverflowPlan | None:
    """*exc* 是超长、且压缩后放得下最新输入时给出压缩计划（不记账）；否则返回 None。"""
    envelope = _overflow_envelope(exc)
    if envelope is None:
        return None
    upstream = envelope.info.upstream_error or {}
    real = _positive(upstream.get(UPSTREAM_ERROR_UPSTREAM_WINDOW_TOKENS))
    if real is not None:
        remember_context_window(model_id, real)
    window = real or _positive(upstream.get(UPSTREAM_ERROR_CONTEXT_WINDOW_TOKENS))
    if window is None:
        window = known_context_window(model_id, await window_of(model_id))
    latest = token_count_with_estimation(latest_input(messages))
    if latest > window:
        logger.warning("latest input (~%d tokens) exceeds %s window %d; not compacting", latest, model_id, window)
        return None
    return OverflowPlan(model_id=model_id, context_window=window)


def compact_on_overflow(
    attempt: Callable[[str], Awaitable[T]],
    window_of: Callable[[str], Awaitable[int]],
    model_id: str,
    messages: Sequence[BaseMessage] = (),
) -> Callable[[str], Awaitable[T]]:
    """包住兜底切换循环里的单次调用：*model_id*（本次起始模型）超长且本轮没压过时改抛 ``OverflowCompactRequested``。"""

    async def guarded(key: str) -> T:
        try:
            return await attempt(key)
        except Exception as exc:
            plan = await plan_for_overflow(exc, key, window_of, messages) if key == model_id else None
            if plan is None or not overflow_ledger.claim(key):
                raise
            logger.warning(
                "context overflow on %s: compacting to %d tokens and retrying once", key, plan.context_window
            )
        # 在 except 外抛：不挂原异常（__context__），切换分类就看不到超长码，不会先去换模型。
        raise OverflowCompactRequested(plan)

    return guarded


def overflow_plan(state: Mapping[str, Any]) -> OverflowPlan | None:
    plan = state.get(OVERFLOW_COMPACT_STATE_KEY)
    return plan if isinstance(plan, OverflowPlan) else None


def overflow_requested(state: Mapping[str, Any]) -> bool:
    """超长重跑中（压或不压都算）：不走后台压缩阶段。"""
    return overflow_plan(state) is not None


def overflow_forces(state: Mapping[str, Any]) -> bool:
    """超长重跑要强制同步压缩。"""
    plan = overflow_plan(state)
    return plan is not None and plan.compact


def compact_breaker(state: Mapping[str, Any], failures: int) -> int:
    """给 ``should_autocompact`` 的连续失败数：超长压缩刚失败的那次重跑按熔断处理，不再压。"""
    plan = overflow_plan(state)
    return MAX_CONSECUTIVE_COMPACT_FAILURES if plan is not None and not plan.compact else failures


def compact_window(state: Mapping[str, Any], model_id: str, profile_window: Any) -> int:
    """本次压缩判断用的窗口：超长重跑按计划里的窗口，否则按档案与已知真实窗口取小（见 ``known_context_window``）。"""
    plan = overflow_plan(state)
    return plan.context_window if plan is not None else known_context_window(model_id, profile_window)


def overflow_checked(state: Mapping[str, Any], compact: Callable[..., Awaitable[T]]) -> Callable[..., Awaitable[T]]:
    """包住同步压缩：超长重跑里压缩抛错或失败（``result.failed``）时改抛 ``OverflowCompactFailed``。"""
    plan = overflow_plan(state)
    if plan is None or not plan.compact:
        return compact

    async def checked(*args: Any, **kwargs: Any) -> T:
        try:
            result = await compact(*args, **kwargs)
        except Exception as exc:
            logger.warning("overflow compaction for %s raised; switching models instead", plan.model_id, exc_info=True)
            reason = f"{type(exc).__name__}: {exc}"
        else:
            if not getattr(result, "failed", False):
                return result
            reason = str(getattr(result, "failure_reason", "") or "failed")
            logger.warning("overflow compaction for %s failed (%s); switching models instead", plan.model_id, reason)
        # 在 except 外抛，理由同 compact_on_overflow。
        raise OverflowCompactFailed(plan, reason)

    return checked


def with_overflow_plan(state: Mapping[str, Any], plan: OverflowPlan) -> dict[str, Any]:
    return {**state, OVERFLOW_COMPACT_STATE_KEY: plan}


def without_compaction(plan: OverflowPlan) -> OverflowPlan:
    return dataclasses.replace(plan, compact=False)
