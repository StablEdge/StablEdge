"""Compaction and usage stages for the agent node（请求组装见 ``agent_node_request``）。"""

import logging
from typing import Any

from app.agent.context import overflow_compact as overflow
from app.agent.context.autocompact import should_autocompact
from app.agent.context.compact import (
    COMPACT_PAYLOAD_CONTEXT_WINDOW,
    COMPACT_PAYLOAD_MESSAGES_BEFORE,
    COMPACT_PAYLOAD_REASON,
    COMPACT_PAYLOAD_TOKENS_BEFORE,
    CUSTOM_EVENT_COMPACT_FAILED,
    CUSTOM_EVENT_COMPACT_STARTED,
    build_post_compact_messages,
    compact_conversation,
    compact_done_payload,
)
from app.agent.context.config import (
    AUTOCOMPACT_TRIGGER_RATIO,
    COMPLEX_AUTOCOMPACT_TRIGGER_RATIO,
    MAX_CONSECUTIVE_COMPACT_FAILURES,
    OPERATOR_AUTOCOMPACT_TRIGGER_RATIO,
    RESEARCHER_AUTOCOMPACT_TRIGGER_RATIO,
)
from app.agent.context.token_calibration import resolve_ratio
from app.agent.context.tokens import token_count_with_estimation
from app.agent.context_fork import active_fork
from app.agent.eventbus.dispatch import dispatch
from app.agent.model_slots import SLOT_AGENT, slot_model
from app.agent.nodes.agent_node_background_compact import (
    BackgroundStage,
    background_compact_stage,
    cancel_background_compact,
    manual_background_compact,
)
from app.agent.nodes.agent_node_request import _prepare_agent_request
from app.agent.nodes.agent_node_usage import _finalize_agent_usage
from app.agent.nodes.agent_subagent_catalog import (
    subagent_context,
    worker_event_fields,
)
from app.agent.state import AgentState
from app.primitives.config import RunnableConfig
from app.runtime.context import current_thread_id

__all__ = [
    "_autocompact_trigger_ratio",
    "_emit_compact_event",
    "_finalize_agent_usage",
    "_maybe_compact",
    "_preflight_boundary_pending",
    "_prepare_agent_request",
]

logger = logging.getLogger(__name__)


def _autocompact_trigger_ratio(
    state: AgentState | dict[str, Any],
    config: RunnableConfig | None = None,
) -> float:
    """Select worker-specific thresholds without changing main Agent defaults."""
    forked = active_fork(config)
    if forked is not None:
        # 带记忆的子执行线是父对话的延续，压缩线与父对话相同。
        return forked.compact_trigger_ratio
    capability = subagent_context(state, config)["capability"]
    if capability == "operable":
        return OPERATOR_AUTOCOMPACT_TRIGGER_RATIO
    if capability == "readonly":
        return RESEARCHER_AUTOCOMPACT_TRIGGER_RATIO
    return COMPLEX_AUTOCOMPACT_TRIGGER_RATIO if state.get("harness") else AUTOCOMPACT_TRIGGER_RATIO


# ---------------------------------------------------------------------------
# Pipeline stages
# ---------------------------------------------------------------------------


def _preflight_boundary_pending(state: AgentState | dict[str, Any]) -> bool:
    """预检的 +1 只覆盖首个尚未发布 epoch 的 Agent 节点。"""
    return bool(state.get("cache_boundary_reasons")) and not bool(state.get("cache_epoch_announced"))


async def _emit_compact_event(
    name: str,
    payload: dict[str, Any],
    config: RunnableConfig | None,
) -> None:
    """派发一帧压缩生命周期事件（started / done / failed）。

    stream_routes 翻译成对应 SSE 帧；前端据此渲染压缩任务卡片三态并把成功
    摘要持久化为 summary segment（跨轮生效的关键）。失败静默——可观测性事件不能影响主对话流。
    """
    await dispatch(name, payload)


async def _maybe_compact(messages, state, engine, skill_registry, config=None, main_prefix=None):
    """Stage 1: conditionally compact conversation history.

    *main_prefix* 是无参协程工厂，返回主对话下一次要发的请求（``MainPrefixRequest``）；
    只在确定要压缩时才构建，失败或返回 ``None`` 时摘要走独立请求。
    """
    model_id = slot_model(state.get("model_config", {}), SLOT_AGENT)
    profile = await engine.get_model_profile(model_id)
    context_window = overflow.compact_window(state, model_id, (profile or {}).get("context_window"))
    # 锚点之后新增消息按会话校准比例估算；换入清锚点时比例不随之丢失（它不在锚点里）。
    ratio = resolve_ratio(state, model_id, _calibration_namespace(state, config))
    context_tokens_before = token_count_with_estimation(
        messages,
        state.get("last_api_usage"),
        state.get("last_usage_message_index", -1),
        ratio,
    )

    usage, usage_index = state.get("last_api_usage"), state.get("last_usage_message_index", -1)
    failures = int(state.get("compact_failure_count", 0) or 0)
    spliced, spliced_payload = False, None
    if state.get("manual_compact"):
        # 主动压缩走后台任务：启动即结束本轮，结果轮后送达；启动不了才同步压。
        if await manual_background_compact(
            messages,
            state,
            engine,
            skill_registry,
            config,
            main_prefix,
            model_id=model_id,
            context_window=context_window,
            tokens=context_tokens_before,
            hard_ratio=_autocompact_trigger_ratio(state, config),
            emit=_emit_compact_event,
        ):
            return messages, False, False, failures, False, None
        cancel_background_compact(state, config)
    elif not overflow.overflow_requested(state):  # 超长重跑不走后台压缩
        stage = await _background_stage_or_sync(
            messages,
            state,
            engine,
            skill_registry,
            config,
            main_prefix,
            model_id=model_id,
            context_window=context_window,
            tokens=context_tokens_before,
        )
        if stage.spliced:
            # 换入是一次成功的压缩：同步熔断计数清零。
            failures = 0
        if stage.handled:
            return stage.messages, stage.spliced, stage.spliced, failures, False, stage.payload
        if stage.spliced:
            # 换入后旧 usage 锚点指向的已不是这段历史；用量取换入时算好的整段口径（固定开销 + 消息估算）。
            messages, usage, usage_index = stage.messages, None, -1
            spliced, spliced_payload = True, stage.payload
            context_tokens_before = stage.tokens or token_count_with_estimation(messages, usage, usage_index, ratio)

    # 主动压缩不看触发线：用户点了就压。换入后未处理完（整段仍在硬线之上）也直接压：只算消息的
    # should_autocompact 看不到 system 与工具，会把它判成不该压。
    forced = bool(state.get("manual_compact")) or spliced or overflow.overflow_forces(state)
    if not forced and not should_autocompact(
        messages,
        usage,
        usage_index,
        context_window=context_window,
        consecutive_failures=overflow.compact_breaker(state, failures),
        trigger_ratio=_autocompact_trigger_ratio(state, config),
        estimate_ratio=ratio,
    ):
        # 同步熔断时不再压，但换入已经改写了历史，仍要按压缩提交。
        return messages, spliced, spliced, failures, False, spliced_payload

    # 可观测化（问题 2）：压缩开始即发帧，前端插入「正在压缩上下文…」
    # 进行中卡片——压缩不再是静默的后台行为。
    await _emit_compact_event(
        CUSTOM_EVENT_COMPACT_STARTED,
        {
            # 与触发器和右下角用量环使用同一真实 usage + 尾部估算口径。
            COMPACT_PAYLOAD_TOKENS_BEFORE: context_tokens_before,
            COMPACT_PAYLOAD_MESSAGES_BEFORE: len(messages),
            COMPACT_PAYLOAD_CONTEXT_WINDOW: context_window,
            **worker_event_fields(state, config),
        },
        config,
    )

    prefix_request = None
    if main_prefix is not None:
        try:
            prefix_request = await main_prefix()
        except Exception:
            logger.warning(
                "Could not prepare the main-prefix compaction request; using standalone summary", exc_info=True
            )
    result = await overflow.overflow_checked(state, compact_conversation)(
        messages,
        engine,
        state,
        skill_registry=skill_registry,
        model_id=model_id,
        context_window=context_window,
        context_tokens_before=context_tokens_before,
        config=config,
        main_prefix=prefix_request,
    )
    compacted_messages = build_post_compact_messages(result)
    compact_payload = None
    if result.failed:
        logger.warning(
            "Compaction failed (%s); applied conservative reduction %d -> %d messages "
            "(~%d tokens -> ~%d tokens). Real history preserved instead of fallback summary.",
            result.failure_reason,
            result.messages_compacted,
            len(compacted_messages),
            result.tokens_before,
            result.tokens_after,
        )
        await _emit_compact_event(
            CUSTOM_EVENT_COMPACT_FAILED,
            {
                COMPACT_PAYLOAD_REASON: result.failure_reason,
                COMPACT_PAYLOAD_TOKENS_BEFORE: result.tokens_before,
                **worker_event_fields(state, config),
            },
            config,
        )
    else:
        logger.info(
            "Compacted %d messages (~%d tokens -> ~%d tokens)",
            result.messages_compacted,
            result.tokens_before,
            result.tokens_after,
        )
        compact_payload = compact_done_payload(result)
    failure_count = failures + 1 if result.failed else 0
    recoverable = bool(state.get("harness") and result.failed and failure_count >= MAX_CONSECUTIVE_COMPACT_FAILURES)
    if result.failed and spliced:
        # 换入后同步压缩又失败：前端已登记这次后台任务，仍发 compact_applied（换入的 payload），
        # 两端都以摘要为起点；本次请求用换入后历史的保守裁剪，摘要消息仍在就按已摘要补发 head。
        return compacted_messages, True, True, failure_count, recoverable, spliced_payload
    return (
        compacted_messages,
        True,
        not result.failed,
        failure_count,
        recoverable,
        compact_payload if not result.failed else None,
    )


async def _background_stage_or_sync(
    messages,
    state,
    engine,
    skill_registry,
    config,
    main_prefix,
    *,
    model_id: str,
    context_window: int,
    tokens: int,
) -> BackgroundStage:
    """后台压缩阶段；它自己出错时不能打断主对话，记下堆栈后原样交回同步路径（取消照常上抛）。"""
    try:
        return await background_compact_stage(
            messages,
            state,
            engine,
            skill_registry,
            config,
            main_prefix,
            model_id=model_id,
            context_window=context_window,
            tokens=tokens,
            hard_ratio=_autocompact_trigger_ratio(state, config),
            emit=_emit_compact_event,
        )
    except Exception:
        logger.warning("Background compaction stage failed; falling back to sync compaction", exc_info=True)
        return BackgroundStage(messages=messages)


def _calibration_namespace(state: AgentState | dict[str, Any], config: RunnableConfig | None) -> str:
    """校准种子的会话键：与 ``_finalize_agent_usage`` 的 effective_thread_id 同一口径（子代理按实例）。"""
    return subagent_context(state, config)["instance_thread_id"] or current_thread_id.get() or ""
