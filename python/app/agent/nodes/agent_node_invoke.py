"""agent 节点的主模型调用：前缀冲突换 epoch 重发一次 + 兜底模型切换与定时回试主模型 + 断网轮询。

从 agent_node 拆出。换模型时请求按新模型重建，cache 快照的 model 指纹随之变化，
每次切换都按 ``MODEL_CHANGED`` 推进 epoch 并在发出前持久化，与普通边界变化同一流程。
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from app.agent.constants import CUSTOM_EVENT_CACHE_EPOCH, RETRY_SOURCE_AGENT
from app.agent.context.cache_boundary import (
    CacheDecision,
    CacheSnapshot,
    bind_cache_decision,
    cache_boundary_coordinator,
    rebase_cache_decision,
)
from app.agent.context.cache_boundary_constants import MAX_CACHE_CONFLICT_REBASES
from app.agent.context.cache_boundary_persist import persist_main_cache_decision
from app.agent.context.cache_epoch_ledger import conflict_rebase_epoch, note_epoch
from app.agent.context.overflow_compact import compact_on_overflow
from app.agent.custom_event_dispatch import emit_custom_event
from app.agent.model_failover import FailoverProbe, classify_failover_reason, invoke_with_failover
from app.agent.model_failover_constants import (
    CUSTOM_EVENT_MODEL_FAILOVER,
    FAILOVER_REASON_CONTEXT_OVERFLOW,
    FAILOVER_REASON_PRIMARY_RESTORED,
)
from app.agent.nodes.agent_node_send import send_main_call
from app.agent.nodes.agent_node_usage import UsageLabels
from app.agent.nodes.prepared_request import PreparedRequest
from app.agent.primary_recheck import RECHECK_ONCE, TurnFailover, as_turn_failover
from app.agent.rate_limit_handoff import RateLimitHandoff
from app.agent.rate_limit_types import RateLimitPolicy
from app.agent.skill_result_constants import (
    CODE_SKILL_RESULT_RETRY_FAILED,
    CODE_SKILL_RESULT_UNLOCATABLE,
    CUSTOM_EVENT_SKILL_RESULT_WITHHELD,
    DETAIL_SKILL_RESULT_RETRY_FAILED,
    DETAIL_SKILL_RESULT_UNLOCATABLE,
    EVENT_FIELD_CALL_IDS,
    EVENT_FIELD_MODEL_CONTENT,
    SKILL_RESULT_RETRY_LIMIT,
    SKILL_RESULT_WITHHELD_PLACEHOLDER,
)
from app.agent.skill_result_retry import (
    rejected_skill_result_ids,
    skill_result_turn_error,
    withhold_in_request,
    withhold_prepared,
)
from app.llm.proxy.errors import is_prompt_cache_conflict

logger = logging.getLogger(__name__)

#: ``_prepare_agent_request`` 的返回值（具名元组，见 ``prepared_request``）。
Prepared = PreparedRequest
PrepareFn = Callable[[str, dict[str, Any]], Awaitable[Prepared]]


@dataclass
class MainCall:
    """一次（可能换过模型的）主请求的全部上下文；切换模型时整体替换。"""

    model_id: str
    prepared: Prepared
    decision: CacheDecision
    capture: dict[str, Any] = field(default_factory=dict)
    persisted_before_llm: bool = False

    @property
    def snapshot(self) -> CacheSnapshot:
        return self.prepared.snapshot


@dataclass
class MainCallContext:
    """调用期间不变的环境：线程、持久化权限、事件字段与 epoch 广播。"""

    thread_id: str
    persist: bool
    config: Any
    event_fields: dict[str, Any]
    compacted: bool
    namespace_for: Callable[[CacheSnapshot], str]
    role: str
    #: 本次节点调用里已经因前缀冲突 409 换 epoch 重发的次数，上限 ``MAX_CACHE_CONFLICT_REBASES``。
    rebase_count: int = 0
    #: 最近一次发出的请求；失败路径（恢复卡）要用它的 epoch 与快照提交 state。
    current: MainCall | None = None
    #: 带兜底切换时由 ``invoke_main_call`` 设置；限流交接靠它判断还能不能切模型。
    failover_probe: FailoverProbe | None = None
    #: 本次节点调用里被 DAB 拒收、已换成占位文本的 Skill 结果（Q279）；换模型重建请求时同样替换。
    withheld_ids: list[str] = field(default_factory=list)
    skill_retries: int = 0
    #: 回试主模型期间为 True：只发一次，可重试的失败也立即放弃（``primary_recheck``）。
    rechecking: bool = False
    #: 用量归属；续写 / 降档前那一段的用量按它记（P-040c）。缺省时按主对话、记在 ``thread_id`` 下。
    usage: UsageLabels | None = None

    def rate_limit_policy(self) -> RateLimitPolicy | None:
        if self.rechecking:
            return RECHECK_ONCE
        return RateLimitHandoff(self.failover_probe) if self.failover_probe is not None else None


async def _announce_epoch(ctx: MainCallContext, call: MainCall, *, catch_up: bool = False) -> None:
    if ctx.persist:
        call.persisted_before_llm = await persist_main_cache_decision(
            call.decision, thread_id=ctx.thread_id, catch_up=catch_up
        )
    await emit_custom_event(
        CUSTOM_EVENT_CACHE_EPOCH,
        {
            "cache_epoch": call.decision.final_epoch,
            "context_meta": call.decision.context_meta,
            "boundary_reasons": list(call.decision.boundary_reasons),
            "persisted_before_llm": call.persisted_before_llm,
            **ctx.event_fields,
        },
        ctx.config,
    )


def _note_sent(ctx: MainCallContext, decision: CacheDecision) -> None:
    """记下即将发给 DAB 的 epoch：不论 Host 有没有落库，DAB 都可能按它登记基线，新一轮与 rebase 不得低于它。"""
    note_epoch(decision.namespace, decision.final_epoch)
    if ctx.persist:
        note_epoch(ctx.thread_id, decision.final_epoch)


async def _send(ctx: MainCallContext, call: MainCall) -> Any:
    _note_sent(ctx, call.decision)
    with bind_cache_decision(call.decision):
        return await send_main_call(ctx, call)  # 每段重试 / 截断纠偏，撞输出上限续写 / 降档（P-040c）


async def _send_with_rebase(ctx: MainCallContext, call: MainCall) -> Any:
    """前缀冲突 409：DAB 在调 provider 前就拒了，原样重发只会撞同一份已登记前缀，所以换 epoch、先持久化再重发，
    payload 不动。新 epoch 优先用 409 里的 next_free_epoch，没有时取 max(本地, 进程内已知最大) + 1（只 +1 会撞上
    DAB 早已登记的下一格）。每次节点调用最多 ``MAX_CACHE_CONFLICT_REBASES`` 次。"""
    while True:
        try:
            return await _send(ctx, call)
        except Exception as exc:
            if ctx.rebase_count >= MAX_CACHE_CONFLICT_REBASES or not is_prompt_cache_conflict(exc):
                raise
            ctx.rebase_count += 1
            target = conflict_rebase_epoch(call.decision, exc, attempt=ctx.rebase_count)
            call.decision = rebase_cache_decision(call.decision, final_epoch=target)
            await _announce_epoch(ctx, call, catch_up=True)


async def _announce_withheld(ctx: MainCallContext, replaced: list[str]) -> None:
    """记下换过的结果并发 ``skill_result_withheld`` 帧；前端据此写回持久历史，派发失败记 warning。"""
    ctx.withheld_ids.extend(cid for cid in replaced if cid not in ctx.withheld_ids)
    await emit_custom_event(
        CUSTOM_EVENT_SKILL_RESULT_WITHHELD,
        {
            EVENT_FIELD_CALL_IDS: replaced,
            EVENT_FIELD_MODEL_CONTENT: SKILL_RESULT_WITHHELD_PLACEHOLDER,
            **ctx.event_fields,
        },
        ctx.config,
        warn=True,
    )


async def _send_withholding_skill_results(ctx: MainCallContext, call: MainCall) -> Any:
    """DAB 拒收某个 Skill 工具结果（Q279）：换成占位文本、换 epoch 后自动重发，最多
    ``SKILL_RESULT_RETRY_LIMIT`` 次；还失败或拿不到 tool_use_id 就抛结构化错误结束这一轮。

    占位文本在重发前就经 ``skill_result_withheld`` 帧写回前端持久历史（下一轮不再撞同一个错），
    成功时由 agent_node 一并写回 graph state。重发次数用完后又被拒的是另一条结果时，也先把它换成占位并发帧
    （不再重发），再结束这一轮：下一轮回放不再带着它。
    """
    while True:
        try:
            return await _send_with_rebase(ctx, call)
        except Exception as exc:
            ids = rejected_skill_result_ids(exc)
            if ids is None:
                raise
            prepared, decision, replaced = withhold_in_request(call.prepared, call.decision, ids)
            if ctx.skill_retries >= SKILL_RESULT_RETRY_LIMIT:
                if replaced:
                    await _announce_withheld(ctx, replaced)
                raise skill_result_turn_error(
                    exc, code=CODE_SKILL_RESULT_RETRY_FAILED, detail=DETAIL_SKILL_RESULT_RETRY_FAILED
                ) from exc
            if not replaced:
                raise skill_result_turn_error(
                    exc, code=CODE_SKILL_RESULT_UNLOCATABLE, detail=DETAIL_SKILL_RESULT_UNLOCATABLE
                ) from exc
            ctx.skill_retries += 1
            logger.warning(
                "DAB rejected %d skill result(s); withheld them and resending (%d/%d)",
                len(replaced),
                ctx.skill_retries,
                SKILL_RESULT_RETRY_LIMIT,
            )
            call.prepared, call.decision = prepared, decision
            await _announce_withheld(ctx, replaced)
            await _announce_epoch(ctx, call)


async def _switch_model(ctx: MainCallContext, call: MainCall, model_id: str, prepare: PrepareFn) -> MainCall:
    capture: dict[str, Any] = {}
    prepared = await prepare(model_id, capture)
    if ctx.withheld_ids:
        prepared, _ = withhold_prepared(prepared, ctx.withheld_ids)
    snapshot = prepared.snapshot
    decision = cache_boundary_coordinator.decide(
        namespace=ctx.namespace_for(snapshot),
        current_epoch=call.decision.final_epoch,
        previous_snapshot=call.snapshot,
        current_snapshot=snapshot,
        compacted=ctx.compacted,
        role=ctx.role,
    )
    switched = MainCall(model_id=model_id, prepared=prepared, decision=decision, capture=capture)
    await _announce_epoch(ctx, switched)
    return switched


async def _recheck_primary(
    ctx: MainCallContext, attempt: Callable[[str], Awaitable[Any]], primary: str, turn: TurnFailover
) -> tuple[bool, Any, TurnFailover]:
    """粘滞期间先用主模型发一次：成功就切回并提示；失败不提示，推迟下次回试。

    :returns: ``(是否切回, 响应, 写回用的粘滞状态)``；没切回时响应为 None。
    """
    ctx.rechecking = True
    try:
        resp = await attempt(primary)
    except Exception as exc:  # 回试是顺手一试：任何失败都回到兜底模型，由它照常处理
        reason = classify_failover_reason(exc)
        logger.warning("primary model recheck failed (reason=%s), staying on %s: %r", reason, turn.sticky, exc)
        return False, None, turn.after_failed_recheck(overflow=reason == FAILOVER_REASON_CONTEXT_OVERFLOW)
    finally:
        ctx.rechecking = False
    logger.info("primary model %s recovered, switching back from %s", primary, turn.sticky)
    await emit_custom_event(
        CUSTOM_EVENT_MODEL_FAILOVER,
        {
            "from_model": turn.sticky,
            "to_model": primary,
            "reason": FAILOVER_REASON_PRIMARY_RESTORED,
            "source": RETRY_SOURCE_AGENT,
            **ctx.event_fields,
        },
        ctx.config,
    )
    return True, resp, TurnFailover(restored=True)


async def invoke_main_call(
    ctx: MainCallContext,
    initial: MainCall,
    *,
    prepare: PrepareFn,
    failover: bool,
    tried: TurnFailover | list[str],
    window_of: Callable[[str], Awaitable[int]],
) -> tuple[Any, MainCall, TurnFailover]:
    """发主请求；*failover* 为 False（如续写父请求的 fork）时只做 409 自愈。

    *tried* 是 ``turn_model`` 读出的本轮粘滞状态；到了回试时间（*initial* 已按主模型准备）先回试主模型，
    仍失败就从兜底模型照常发。

    :returns: ``(响应, 最终生效的 MainCall, 写回用的粘滞状态)``。
    """
    turn = as_turn_failover(tried)
    ctx.current = initial

    async def attempt(model_id: str) -> Any:
        call = ctx.current or initial
        if model_id != call.model_id:
            ctx.current = call = await _switch_model(ctx, call, model_id, prepare)
        return await _send_withholding_skill_results(ctx, call)

    if not failover:
        return await attempt(initial.model_id), initial, turn
    start = initial.model_id
    if turn.recheck_due:
        restored, resp, turn = await _recheck_primary(ctx, attempt, initial.model_id, turn)
        if restored:
            return resp, ctx.current or initial, turn
        start = turn.sticky
    ctx.failover_probe = FailoverProbe()
    resp, _model, failed = await invoke_with_failover(
        compact_on_overflow(attempt, window_of, start, initial.prepared.wire_history),  # 超长先压缩重试
        model_id=start,
        tried=turn.tried,
        source=RETRY_SOURCE_AGENT,
        config=ctx.config,
        window_of=window_of,
        event_fields=ctx.event_fields,
        probe=ctx.failover_probe,
    )
    return resp, ctx.current or initial, turn.with_tried(failed)


def context_window_lookup(engine: Any) -> Callable[[str], Awaitable[int]]:
    """上下文超长切换时按窗口挑模型；取不到档案记 0（不参与“更大窗口”比较）。"""

    async def window_of(model_key: str) -> int:
        try:
            profile = await engine.get_model_profile(model_key)
        except Exception:
            logger.debug("model profile lookup failed for %s", model_key, exc_info=True)
            return 0
        try:
            return int((profile or {}).get("context_window") or 0)
        except (TypeError, ValueError):
            return 0

    return window_of
