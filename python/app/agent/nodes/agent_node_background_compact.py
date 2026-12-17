"""agent 节点入口的后台压缩阶段（非阻断式上下文压缩设计 §4.4）。

位置与 ``background_inbox`` 收子代理结论相同：在本节点调主模型之前。

- 有已就绪的任务：校验通过就换入（``compact_applied``），不过就丢弃（``compact_discarded``）；
- 到硬线：先按快照校验在途任务，注定丢弃的立即取消；否则最多等 ``BACKGROUND_COMPACT_HARD_WAIT_SECONDS``，
  等不到就取消，交回同步压缩；
- 在软线与硬线之间、没有任务：选切点启动任务（``compact_background_started``），本节点不等待。
  上一轮移交的任务还没送达时不启动：新任务会覆盖前端暂存，让快做完的那份白做。
- 用户点「压缩」（``manual_background_compact``）：不看触发线，启动任务后本轮立即结束，结果轮后送达；
  选不出切点或不适用时交回同步压缩。

任务归属本条流（``current_stream_id``）；流把切点翻成前端锚点后才可换入，流结束时作废（见 ``compact_stream``）。
换入后同一条流可以再启动，但换入的那次入口不启动，要等历史有新增、用量又在软硬线之间（``restart_blocked``）。

不适用的路径（headless、无人值守、子代理、带记忆 Fork）原样交回同步压缩。
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from app.agent.context.autocompact import get_autocompact_threshold
from app.agent.context.background_compact import (
    BackgroundCompactRegistry,
    SpliceOutcome,
    background_compact_eligible,
    background_compact_registry,
    in_background_band,
    splice_job,
    splice_ready,
    start_background_compact,
)
from app.agent.context.background_compact_constants import (
    COMPACT_PAYLOAD_COMPACTION_ID,
    COMPACT_PAYLOAD_CUT_MESSAGE_ID,
    COMPACT_PAYLOAD_MESSAGES_RETAINED,
    CUSTOM_EVENT_COMPACT_APPLIED,
    CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED,
    CUSTOM_EVENT_COMPACT_DISCARDED,
    HOST_BACKGROUND_WAKE_STATE_KEY,
    UNATTENDED_STATE_KEY,
)
from app.agent.context.compact import (
    COMPACT_PAYLOAD_CONTEXT_WINDOW,
    COMPACT_PAYLOAD_REASON,
    COMPACT_PAYLOAD_TOKENS_BEFORE,
    CUSTOM_EVENT_COMPACT_DONE,
    compact_done_payload,
)
from app.agent.context.compact_cut import validate_snapshot
from app.agent.context.compact_main_prefix import MainPrefixRequest
from app.agent.context.compact_registry import CompactJob
from app.agent.context.config import BACKGROUND_COMPACT_HARD_WAIT_SECONDS, MANUAL_COMPACT_TAIL_TOKENS
from app.agent.context_fork import active_fork
from app.agent.nodes.agent_node_cut_compact import hard_line_cut_compact
from app.agent.nodes.agent_subagent_catalog import subagent_context
from app.llm.engine import LLMEngine
from app.primitives.config import RunnableConfig
from app.primitives.messages import BaseMessage
from app.runtime.context import current_stream_id, current_thread_id
from app.tools import delegate_background as bg

logger = logging.getLogger(__name__)

EmitEvent = Callable[[str, dict[str, Any], RunnableConfig | None], Awaitable[None]]
MainPrefixFactory = Callable[[], Awaitable[MainPrefixRequest | None]]


@dataclass(frozen=True)
class BackgroundStage:
    messages: list[BaseMessage]
    #: 本节点换入了后台结果（历史已改写）。
    spliced: bool = False
    #: ``True`` 表示本节点不再需要同步压缩；``False`` 交回同步路径（可能已在换入后的历史上）。
    handled: bool = False
    #: 换入成功时的 ``compact_applied`` payload，cache 裁决后由节点发出；同步压缩随后又压了一次时以同步结果为准。
    payload: dict[str, Any] | None = None
    #: 换入后的整段用量（含 system 与工具）；交回同步路径时作为同步压缩的 tokens_before。
    tokens: int | None = None


def compact_event_name(payload: dict[str, Any]) -> str:
    """压缩完成帧的事件名：带 compaction_id 的是后台换入，否则是同步压缩。"""
    return CUSTOM_EVENT_COMPACT_APPLIED if payload.get(COMPACT_PAYLOAD_COMPACTION_ID) else CUSTOM_EVENT_COMPACT_DONE


def background_namespace(state: dict[str, Any], run_config: RunnableConfig | None) -> str | None:
    """主对话的会话 namespace；不适用后台压缩时返回 ``None``。"""
    context = subagent_context(state, run_config)
    standalone = active_fork(run_config) is None and not (context["instance_thread_id"] or context["worker_id"])
    # 无人值守 / 宿主后台唤醒轮（invocation 写入 state）没有前端在消费流，结果无人认领。
    unattended = bool(state.get(UNATTENDED_STATE_KEY) or state.get(HOST_BACKGROUND_WAKE_STATE_KEY))
    if not background_compact_eligible(surface=state.get("surface"), unattended=unattended, standalone=standalone):
        return None
    return current_thread_id.get() or None


def cancel_background_compact(state: dict[str, Any], run_config: RunnableConfig | None) -> None:
    """同步压缩会整体改写历史，在途任务的切点随之失效，提前取消省掉白做的摘要。"""
    namespace = background_namespace(state, run_config)
    if namespace is not None:
        background_compact_registry.cancel(namespace)


def _applied_payload(outcome: SpliceOutcome) -> dict[str, Any]:
    assert outcome.result is not None
    return {
        **compact_done_payload(outcome.result),
        COMPACT_PAYLOAD_COMPACTION_ID: outcome.job.snapshot.compaction_id,
        COMPACT_PAYLOAD_CUT_MESSAGE_ID: outcome.job.snapshot.cut_message_id,
        COMPACT_PAYLOAD_MESSAGES_RETAINED: outcome.messages_retained,
    }


async def _emit_discarded(registry: BackgroundCompactRegistry, namespace: str, emit: EmitEvent, config) -> None:
    job = registry.take_discarded(namespace)
    if job is not None and job.discard_reason is not None:
        await emit(
            CUSTOM_EVENT_COMPACT_DISCARDED,
            {
                COMPACT_PAYLOAD_COMPACTION_ID: job.snapshot.compaction_id,
                COMPACT_PAYLOAD_REASON: str(job.discard_reason),
            },
            config,
        )


async def _splice_at_hard_line(
    registry: BackgroundCompactRegistry,
    namespace: str,
    messages: list[BaseMessage],
    *,
    state: dict[str, Any],
    skill_registry: Any,
    model_id: str,
    context_window: int,
    context_tokens: int | None,
) -> SpliceOutcome | None:
    pending = registry.get(namespace)
    if pending is None:
        return None
    # 模型 / 窗口已换、切点之前的历史已变：结果注定丢弃，不白等，立即取消走同步。
    reason = validate_snapshot(pending.snapshot, messages, model_id=model_id, context_window=context_window)
    if reason is not None:
        registry.cancel(namespace, reason)
        return None
    job = await registry.wait(namespace, BACKGROUND_COMPACT_HARD_WAIT_SECONDS)
    if job is None:
        logger.info("Background compaction not ready at the hard line, falling back to sync | ns=%s", namespace)
        registry.cancel(namespace)
        return None
    return splice_job(
        registry,
        job,
        messages,
        state=state,
        skill_registry=skill_registry,
        model_id=model_id,
        context_window=context_window,
        context_tokens=context_tokens,
    )


async def background_compact_stage(
    messages: list[BaseMessage],
    state: dict[str, Any],
    engine: LLMEngine,
    skill_registry: Any,
    config: RunnableConfig | None,
    main_prefix: MainPrefixFactory | None,
    *,
    model_id: str,
    context_window: int,
    tokens: int,
    hard_ratio: float,
    emit: EmitEvent,
    registry: BackgroundCompactRegistry = background_compact_registry,
) -> BackgroundStage:
    namespace = background_namespace(state, config)
    if namespace is None:
        return BackgroundStage(messages=messages)
    hard = get_autocompact_threshold(context_window, hard_ratio)
    validation = {
        "state": state,
        "skill_registry": skill_registry,
        "model_id": model_id,
        "context_window": context_window,
        "context_tokens": tokens,
    }
    outcome = splice_ready(registry, namespace, messages, **validation)
    if outcome is None and tokens >= hard:
        outcome = await _splice_at_hard_line(registry, namespace, messages, **validation)
    await _emit_discarded(registry, namespace, emit, config)
    if tokens >= hard and (outcome is None or outcome.messages is None):
        # 没有可换入的后台结果：先试一次命中主前缀缓存的切点整理，不适用再交回整段同步压缩。
        outcome = await hard_line_cut_compact(
            registry, namespace, messages, engine=engine, config=config, main_prefix=main_prefix, emit=emit,
            hard_ratio=hard_ratio, **validation,
        )  # fmt: skip
    if outcome is not None and outcome.messages is not None and outcome.result is not None:
        registry.mark_spliced(outcome.job, len(outcome.messages))
        # 尾部估算失准、换入后整段上下文（含 system 与工具）仍在硬线之上：交回同步路径在换入后的历史上再压一次。
        return BackgroundStage(
            messages=outcome.messages,
            spliced=True,
            handled=outcome.result.tokens_after < hard,
            payload=_applied_payload(outcome),
            tokens=outcome.result.tokens_after,
        )
    if tokens >= hard:
        return BackgroundStage(messages=messages)
    idle = (
        registry.get(namespace) is None
        and not registry.restart_blocked(namespace, current_stream_id.get(), len(messages))
        and not post_turn_pending(namespace)
    )
    if idle and in_background_band(tokens, context_window=context_window, hard_ratio=hard_ratio):
        await _start(
            registry,
            namespace,
            messages,
            state,
            engine,
            config,
            main_prefix,
            emit,
            model_id=model_id,
            context_window=context_window,
            hard_ratio=hard_ratio,
            tokens=tokens,
        )
    # 在途任务若轮末移交 worker 通道，附件与前后 token 按本轮最后一次节点入口生成（compact_handoff）。
    registry.note_latest(namespace, state, skill_registry, messages=messages, tokens=tokens)
    return BackgroundStage(messages=messages, handled=True)


async def _start(
    registry: BackgroundCompactRegistry,
    namespace: str,
    messages: list[BaseMessage],
    state: dict[str, Any],
    engine: LLMEngine,
    config: RunnableConfig | None,
    main_prefix: MainPrefixFactory | None,
    emit: EmitEvent,
    *,
    model_id: str,
    context_window: int,
    hard_ratio: float,
    tokens: int,
    tail_cap: int | None = None,
) -> CompactJob | None:
    prefix_request = None
    if main_prefix is not None:
        try:
            prefix_request = await main_prefix()
        except Exception:
            logger.warning("Could not prepare the main-prefix request for background compaction", exc_info=True)
    job = start_background_compact(
        registry,
        namespace,
        messages,
        state=state,
        engine=engine,
        model_id=model_id,
        context_window=context_window,
        hard_ratio=hard_ratio,
        tokens_before=tokens,
        config=config,
        main_prefix=prefix_request,
        owner=current_stream_id.get(),
        tail_cap=tail_cap,
    )
    if job is None:
        return None
    await emit(
        CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED,
        {
            COMPACT_PAYLOAD_COMPACTION_ID: job.snapshot.compaction_id,
            COMPACT_PAYLOAD_CUT_MESSAGE_ID: job.snapshot.cut_message_id,
            COMPACT_PAYLOAD_TOKENS_BEFORE: tokens,
            COMPACT_PAYLOAD_CONTEXT_WINDOW: context_window,
        },
        config,
    )
    return job


def post_turn_pending(namespace: str) -> bool:
    """上一轮移交的压缩还在跑、或做完还没被前端认领结算。"""
    return bg.has_open_kind(namespace, bg.KIND_COMPACTION)


async def manual_background_compact(
    messages: list[BaseMessage],
    state: dict[str, Any],
    engine: LLMEngine,
    skill_registry: Any,
    config: RunnableConfig | None,
    main_prefix: MainPrefixFactory | None,
    *,
    model_id: str,
    context_window: int,
    tokens: int,
    hard_ratio: float,
    emit: EmitEvent,
    registry: BackgroundCompactRegistry = background_compact_registry,
) -> bool:
    """用户主动压缩走任务模型（设计 §4.4「手动压缩」）：启动后台任务就返回 ``True``，本轮不再等摘要。

    尾部收紧到 ``MANUAL_COMPACT_TAIL_TOKENS``，摘要覆盖绝大部分历史；上一轮移交的任务未送达时不重复启动，同样返回 ``True``；
    不适用、已熔断或选不出切点（无带锚点的模型消息，或整段历史小于该尾部预算）返回 ``False``，调用方走同步压缩。
    """
    namespace = background_namespace(state, config)
    if namespace is None:
        return False
    if post_turn_pending(namespace):
        logger.info("Manual compaction skipped: a post-turn compaction is still pending | ns=%s", namespace)
        return True
    # 本条流里不会有在途任务（上一条流的已移交或作废），稳妥起见仍先取消。
    registry.cancel(namespace)
    try:
        job = await _start(
            registry,
            namespace,
            messages,
            state,
            engine,
            config,
            main_prefix,
            emit,
            model_id=model_id,
            context_window=context_window,
            hard_ratio=hard_ratio,
            tokens=tokens,
            tail_cap=MANUAL_COMPACT_TAIL_TOKENS,
        )
    except Exception:
        # 启动出错不能打断用户的压缩请求：记下堆栈，交回同步压缩（调用方会先取消半启动的任务）。
        logger.warning("Manual background compaction failed to start; falling back to sync", exc_info=True)
        return False
    if job is None:
        return False
    registry.note_latest(namespace, state, skill_registry, messages=messages, tokens=tokens)
    return True
