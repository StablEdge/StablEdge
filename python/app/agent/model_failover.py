"""主模型调用失败时的兜底模型切换（静默切换 + model_failover 提醒）。

分类、选模型、切换循环三件事都在这里，agent 节点只提供"用某个模型发一次"的闭包：

- ``classify_failover_reason``：沿异常链判定是否值得换模型、以什么原因换；鉴权、409、
  LeakGuard、参数错误一律不换（换模型只会掩盖问题或重复失败）；
- ``select_fallback_model``：先走优先候选（后继 → 同名 → 对话兜底槽，见 ``model_failover_hints``），
  再按用户配置的兜底链顺序挑下一个，跳过本轮已失败的与当前账号未开通的；都没有时从已开通
  模型里随机挑一个没试过的（模型不可用时不随机）；上下文超长只挑窗口更大的；
- ``invoke_with_failover``：最多切 ``MAX_MODEL_FAILOVERS`` 次，每次切换派发
  ``model_failover`` 事件；全部失败时把试过的兜底模型挂在原异常上原样抛出；模型不可用且
  没有候选时改抛 ``MODEL_UNAVAILABLE_NO_FALLBACK``，前端据此提示「请换一个」。

断网不在这里处理：``llm_retry`` 在离线时进入网络轮询，轮询超时的异常带
``NETWORK_OFFLINE_ATTR`` 标记，本模块见到直接抛出，不换模型。
"""

from __future__ import annotations

import logging
import random
import threading
from collections.abc import Awaitable, Callable, Iterable
from typing import TYPE_CHECKING, Any, TypeVar

from app.agent.custom_event_dispatch import emit_custom_event
from app.agent.llm_retry import classify_llm_error
from app.agent.model_failover_constants import (
    CONTEXT_OVERFLOW_CODES,
    CONTEXT_OVERFLOW_TEXT_MARKERS,
    CUSTOM_EVENT_MODEL_FAILOVER,
    FAILOVER_REASON_CONTEXT_OVERFLOW,
    FAILOVER_REASON_MODEL_UNAVAILABLE,
    FAILOVER_REASON_QUOTA_EXHAUSTED,
    FAILOVER_REASON_RATE_LIMITED,
    FAILOVER_REASON_TRANSIENT_EXHAUSTED,
    FAILOVER_TRIED_ATTR,
    HTTP_STATUS_CONFLICT,
    HTTP_STATUS_FORBIDDEN,
    HTTP_STATUS_NOT_FOUND,
    HTTP_STATUS_PARAMETER_ERRORS,
    HTTP_STATUS_TOO_MANY_REQUESTS,
    HTTP_STATUS_UNAUTHORIZED,
    MAX_FALLBACK_CHAIN_LENGTH,
    MAX_MODEL_FAILOVERS,
    MODEL_UNAVAILABLE_CODES,
    MODEL_UNAVAILABLE_TEXT_MARKERS,
    NETWORK_OFFLINE_ATTR,
    NO_FAILOVER_CATEGORIES,
    NO_FAILOVER_CODE_PREFIXES,
    NO_FAILOVER_CODES,
    NO_FAILOVER_TEXT_MARKERS,
    QUOTA_EXHAUSTED_FAILOVER_CODES,
    QUOTA_EXHAUSTED_TEXT_MARKERS,
    RATE_LIMIT_CODES,
    RATE_LIMIT_TEXT_MARKERS,
    STATE_FAILOVER_MODEL,
    STATE_FAILOVER_RECHECK_AT,
    STATE_FAILOVER_TRIED_MODELS,
)
from app.agent.model_failover_hints import default_agent_slot, no_fallback_error, preferred_fallbacks, quota_exclusions
from app.llm.proxy.errors import BackendProxyHttpError

if TYPE_CHECKING:
    from app.llm.model_catalog import CatalogSnapshot

logger = logging.getLogger(__name__)

T = TypeVar("T")


def _exception_chain(exc: BaseException) -> list[BaseException]:
    chain: list[BaseException] = []
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        chain.append(current)
        current = current.__cause__ or current.__context__
    return chain


def _classify_structured(error: BackendProxyHttpError) -> str | None:
    info = error.info
    code = (info.code or "").upper()
    statuses = {error.status, info.upstream_http_status}
    if error.status == HTTP_STATUS_CONFLICT or info.category in NO_FAILOVER_CATEGORIES:
        return None
    skill_rejected = info.skill_validation_ids is not None  # Q279：换模型发的是同一份历史
    if skill_rejected or code in NO_FAILOVER_CODES or code.startswith(NO_FAILOVER_CODE_PREFIXES):
        return None
    if code in CONTEXT_OVERFLOW_CODES:
        return FAILOVER_REASON_CONTEXT_OVERFLOW
    if code in QUOTA_EXHAUSTED_FAILOVER_CODES:
        return FAILOVER_REASON_QUOTA_EXHAUSTED
    if code in RATE_LIMIT_CODES or HTTP_STATUS_TOO_MANY_REQUESTS in statuses:
        return FAILOVER_REASON_RATE_LIMITED
    if code in MODEL_UNAVAILABLE_CODES or HTTP_STATUS_NOT_FOUND in statuses:
        return FAILOVER_REASON_MODEL_UNAVAILABLE
    if statuses & {HTTP_STATUS_UNAUTHORIZED, HTTP_STATUS_FORBIDDEN, *HTTP_STATUS_PARAMETER_ERRORS}:
        return None
    return FAILOVER_REASON_TRANSIENT_EXHAUSTED if classify_llm_error(error) else None


def classify_failover_reason(exc: BaseException) -> str | None:
    """主模型调用的最终失败值不值得换模型；值得时返回原因（``FAILOVER_REASON_*``）。

    调用方保证 *exc* 是重试守卫放弃之后的异常：瞬时错误到这里一定已重试耗尽。
    结构化信封以第一处 ``BackendProxyHttpError`` 为准；只剩文本的包装异常按稳定码兜底。
    断网轮询超时（带 ``NETWORK_OFFLINE_ATTR``）不换模型。
    """
    chain = _exception_chain(exc)
    if any(getattr(item, NETWORK_OFFLINE_ATTR, False) for item in chain):
        return None
    for item in chain:
        if isinstance(item, BackendProxyHttpError):
            return _classify_structured(item)
    text = " ".join(f"{type(item).__name__} {item}" for item in chain).lower()
    if any(marker in text for marker in NO_FAILOVER_TEXT_MARKERS):
        return None
    if any(marker in text for marker in CONTEXT_OVERFLOW_TEXT_MARKERS):
        return FAILOVER_REASON_CONTEXT_OVERFLOW
    if any(marker in text for marker in MODEL_UNAVAILABLE_TEXT_MARKERS):
        return FAILOVER_REASON_MODEL_UNAVAILABLE
    if any(marker in text for marker in QUOTA_EXHAUSTED_TEXT_MARKERS):
        return FAILOVER_REASON_QUOTA_EXHAUSTED
    if any(marker in text for marker in RATE_LIMIT_TEXT_MARKERS):
        return FAILOVER_REASON_RATE_LIMITED
    return FAILOVER_REASON_TRANSIENT_EXHAUSTED if any(classify_llm_error(item) for item in chain) else None


async def select_fallback_model(
    *,
    current: str,
    tried: Iterable[str],
    chain: list[str],
    enabled: set[str],
    reason: str,
    window_of: Callable[[str], Awaitable[int]],
    rng: random.Random | None = None,
    preferred: Iterable[str] = (),
    pool_excluded: Iterable[str] = (),
) -> str | None:
    """挑下一个兜底模型；没有可用候选时返回 ``None``。

    顺序：*preferred*（后继 → 同名 → 对话兜底槽）→ *chain* → 随机池。随机池不含 *pool_excluded*
    （额度用尽短时排除）；原因是模型不可用时不进随机池（停下让用户选）。*tried* 里的任何一步都不挑。
    *enabled* 为空表示"无法校验"（取不到可用清单）：链上的模型照常尝试，随机兜底则跳过
    ——不能从空集里随机，也不能凭空猜一个 key。
    """
    excluded = {current, *tried}
    ordered = [key for key in dict.fromkeys([*preferred, *chain]) if key and key not in excluded]
    if enabled:
        ordered = [key for key in ordered if key in enabled]
    pool = sorted(enabled - excluded - set(ordered) - set(pool_excluded))
    if reason == FAILOVER_REASON_MODEL_UNAVAILABLE:
        pool = []
    if reason == FAILOVER_REASON_CONTEXT_OVERFLOW:
        current_window = await window_of(current)
        if current_window > 0:
            windows = {key: await window_of(key) for key in [*ordered, *pool]}
            ordered = [key for key in ordered if windows[key] > current_window]
            bigger = [key for key in pool if windows[key] > current_window]
            # 上下文超长时随机没有意义：直接挑窗口最大的那个。
            pool = sorted(bigger, key=lambda key: windows[key], reverse=True)[:1]
    if ordered:
        return ordered[0]
    if not pool:
        return None
    return (rng or random).choice(pool)


class FallbackChainStore:
    """设置页「兜底模型链」的进程内副本；真源在前端持久化，sidecar 就绪 / 修改时推送。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._models: list[str] = []

    def get(self) -> list[str]:
        with self._lock:
            return list(self._models)

    def set(self, models: Iterable[str]) -> list[str]:
        cleaned = [key for key in dict.fromkeys(str(m).strip() for m in models) if key]
        with self._lock:
            self._models = cleaned[:MAX_FALLBACK_CHAIN_LENGTH]
            return list(self._models)


fallback_chain_store = FallbackChainStore()


class FailoverProbe:
    """``invoke_with_failover`` 对当前这次调用的只读视图：如果现在失败，还能不能切到下一个模型。

    限流交接（``rate_limit_handoff``）靠它决定 429 是立即交给切换还是按常规退避重发。
    候选判断与切换循环共用 ``_next_model``，不另写一套规则。未绑定（不在切换循环内）时一律报告不能切。
    """

    def __init__(self) -> None:
        self._next: Callable[[str], Awaitable[str | None]] | None = None

    def bind(self, next_model: Callable[[str], Awaitable[str | None]]) -> None:
        self._next = next_model

    async def can_switch(self, reason: str) -> bool:
        return self._next is not None and await self._next(reason) is not None


def reset_failover_fields() -> dict[str, Any]:
    """每轮开始时清掉轮内粘滞：下一轮回到用户选的原模型。"""
    return {STATE_FAILOVER_MODEL: "", STATE_FAILOVER_TRIED_MODELS: [], STATE_FAILOVER_RECHECK_AT: 0.0}


async def _catalog_snapshot() -> CatalogSnapshot:
    from app.llm.model_catalog import catalog_snapshot

    return await catalog_snapshot()


async def _candidate_inputs(
    current: str,
    *,
    catalog_loader: Callable[[], Awaitable[CatalogSnapshot]] | None,
    enabled_loader: Callable[[], Awaitable[set[str]]] | None,
    agent_slot_loader: Callable[[], str] | None,
) -> tuple[set[str], list[str], set[str]]:
    """``(已开通模型, 优先候选, 声明不能对话的模型)``。只给 *enabled_loader* 时按旧口径只校验开通。"""
    if catalog_loader is None and enabled_loader is not None:
        return await enabled_loader(), [], set()
    snapshot = await (catalog_loader or _catalog_snapshot)()
    preferred = preferred_fallbacks(current, snapshot, (agent_slot_loader or default_agent_slot)())
    return snapshot.keys, preferred, snapshot.non_chat_keys


async def invoke_with_failover(
    invoke: Callable[[str], Awaitable[T]],
    *,
    model_id: str,
    tried: Iterable[str] = (),
    source: str,
    config: Any = None,
    window_of: Callable[[str], Awaitable[int]],
    event_fields: dict[str, Any] | None = None,
    enabled_loader: Callable[[], Awaitable[set[str]]] | None = None,
    chain_loader: Callable[[], list[str]] | None = None,
    probe: FailoverProbe | None = None,
    catalog_loader: Callable[[], Awaitable[CatalogSnapshot]] | None = None,
    agent_slot_loader: Callable[[], str] | None = None,
) -> tuple[T, str, list[str]]:
    """用 *model_id* 调一次；可切换的失败按兜底规则换模型重发。

    :param invoke: 以模型 key 为入参的协程工厂；换模型时由它负责按新模型重建请求。
    :param tried: 本轮此前已失败的模型（轮内粘滞时由 state 带入）。
    :param probe: 绑定到本次切换循环的候选探针，供 *invoke* 内部的限流交接查询。
    :param catalog_loader: 目录（可用模型 + 后继）；缺省时请求 DAB。只给 *enabled_loader* 时不算优先候选。
    :param agent_slot_loader: 对话兜底槽（回退顺序第 ③ 步）；缺省取设置页「对话」槽。
    :returns: ``(响应, 实际生效的模型, 本轮已失败的模型)``。
    :raises: 不可切换的失败、切换次数用尽或无候选时抛出最后一次异常；若曾切换过，
        异常上挂 ``FAILOVER_TRIED_ATTR``（试过的兜底模型列表）。模型不可用终局时抛的是
        ``CODE_MODEL_UNAVAILABLE_NO_FALLBACK`` 的结构化错误（``__cause__`` 为原异常）。
    """
    failed = list(dict.fromkeys(tried))
    # 轮内粘滞时此前每个失败的模型都对应一次切换，次数上限按整轮算。
    prior_switches = len(failed)
    attempted: list[str] = []
    current = model_id
    # 回退顺序 ①～③ 按本轮原模型算（轮内粘滞时是此前第一个失败的模型），不随每次切换改变基准。
    origin = failed[0] if failed else model_id

    async def next_model(reason: str) -> str | None:
        if prior_switches + len(attempted) >= MAX_MODEL_FAILOVERS:
            return None
        enabled, preferred, non_chat = await _candidate_inputs(
            origin,
            catalog_loader=catalog_loader,
            enabled_loader=enabled_loader,
            agent_slot_loader=agent_slot_loader,
        )
        return await select_fallback_model(
            current=current,
            tried=[*failed, *non_chat],  # 目录声明不能对话的模型（P-034）和已失败的一样不挑
            chain=(chain_loader or fallback_chain_store.get)(),
            enabled=enabled,
            reason=reason,
            window_of=window_of,
            preferred=preferred,
            pool_excluded=quota_exclusions.active(),
        )

    if probe is not None:
        probe.bind(next_model)
    while True:
        try:
            return await invoke(current), current, failed
        except Exception as exc:
            reason = classify_failover_reason(exc)
            if reason == FAILOVER_REASON_QUOTA_EXHAUSTED:
                quota_exclusions.add(current)
            if reason is None:
                _mark_tried(exc, attempted)
                raise
            if current not in failed:
                failed.append(current)
            nxt = await next_model(reason)
            if nxt is None:
                _mark_tried(exc, attempted)
                if reason != FAILOVER_REASON_MODEL_UNAVAILABLE:
                    raise
                # 模型下架 / 不可用且无候选：不再随机换，以稳定码结束，前端提示用户自己选。
                envelope = next((e for e in _exception_chain(exc) if isinstance(e, BackendProxyHttpError)), None)
                terminal = no_fallback_error(exc, envelope)
                _mark_tried(terminal, attempted)
                raise terminal from exc
            logger.warning("model failover (source=%s reason=%s): %s -> %s", source, reason, current, nxt)
            await emit_custom_event(
                CUSTOM_EVENT_MODEL_FAILOVER,
                {
                    "from_model": current,
                    "to_model": nxt,
                    "reason": reason,
                    "source": source,
                    "attempt": prior_switches + len(attempted) + 1,
                    "max_attempts": MAX_MODEL_FAILOVERS,
                    **(event_fields or {}),
                },
                config,
            )
            attempted.append(nxt)
            current = nxt


def _mark_tried(exc: BaseException, attempted: list[str]) -> None:
    if not attempted:
        return
    try:
        setattr(exc, FAILOVER_TRIED_ATTR, list(attempted))
    except AttributeError:  # pragma: no cover - 只读异常对象极少见，丢失标记只影响恢复卡文案
        logger.debug("cannot tag exception with failover attempts", exc_info=True)


def failover_attempts(exc: BaseException) -> list[str]:
    """异常链上记录的兜底尝试（恢复卡如实上报 ``fallback_attempted``）。"""
    for item in _exception_chain(exc):
        value = getattr(item, FAILOVER_TRIED_ATTR, None)
        if isinstance(value, list):
            return list(value)
    return []
