"""后台（非阻断）压缩任务（非阻断式上下文压缩设计 §4.4 / §4.5）。

到软线时 ``start_background_compact`` 选切点、记快照，用 ``asyncio.create_task`` 在后台只摘要
切点之前的历史，立即返回；主循环照常工作。节点入口用 ``take_ready`` 收走已就绪的结果，经
``validate_snapshot`` 校验后用 ``compact.build_spliced_messages`` 换入；校验不过就 ``discard``。

后台结果只缓存摘要正文；技能附件与 Harness checkpoint 在换入时按**当前** state 生成，摘要生成期间
推进的 todo 与新激活的技能都如实反映，技能变化也不再让摘要白做。

登记表见 ``compact_registry``：按会话 namespace 登记，任务属于启动它的那条流，P0 只在本轮内送达，
流结束时作废（``end_turn``）；切点翻不成前端锚点时由流作废（``abandon``），两端历史不分叉。
"""

from __future__ import annotations

import dataclasses
import logging
from collections.abc import Sequence
from dataclasses import dataclass
from functools import partial
from typing import Any

from app.agent.context.autocompact import get_autocompact_threshold
from app.agent.context.background_compact_constants import CompactDiscardReason
from app.agent.context.compact import (
    CompactResult,
    assemble_compact_result,
    build_spliced_messages,
    summary_call_for,
)
from app.agent.context.compact_attachments import post_compact_attachments, skill_runtime_state
from app.agent.context.compact_cut import (
    last_iteration_tokens,
    prefix_only_call,
    select_cut,
    take_snapshot,
    validate_snapshot,
)
from app.agent.context.compact_main_prefix import MainPrefixRequest
from app.agent.context.compact_registry import (
    BackgroundCompactRegistry,
    CompactJob,
    SummaryRunner,
    background_compact_registry,
    is_transient_failure,
)
from app.agent.context.compact_summary import SummaryCall, prepare_summary_input, request_summary
from app.agent.context.compact_summary_text import plan_for_history
from app.agent.context.compact_tokens import context_tokens_after, fixed_overhead_tokens, summed_message_tokens
from app.agent.context.config import (
    BACKGROUND_COMPACT_RETRY_BACKOFF_SECONDS,
    COMPACT_SPLICE_RESERVED_TOKENS,
    MAX_CONSECUTIVE_COMPACT_FAILURES,
    TOKEN_ESTIMATE_DEFAULT_RATIO,
    background_soft_ratio,
    background_target_ratio,
)
from app.agent.context.token_calibration import resolve_ratio
from app.agent.context.tokens import scaled_estimate_tokens
from app.agent.services.mode_policy import is_remote_surface
from app.llm.engine import LLMEngine
from app.primitives.messages import BaseMessage

logger = logging.getLogger(__name__)

__all__ = [
    "BackgroundCompactRegistry",
    "CompactJob",
    "SpliceOutcome",
    "SummaryRunner",
    "background_compact_eligible",
    "background_compact_registry",
    "in_background_band",
    "is_transient_failure",
    "soft_threshold_tokens",
    "splice_job",
    "splice_ready",
    "start_background_compact",
    "summarize_prefix",
    "with_spliced_context_tokens",
]


@dataclass(frozen=True)
class SpliceOutcome:
    """一次换入尝试的结果：``messages`` 为 ``None`` 表示校验未过、结果已丢弃。

    ``result`` 是换入时按当前 state 补上附件的结果，``compact_applied`` payload 以它为准。
    """

    job: CompactJob
    messages: list[BaseMessage] | None
    discard_reason: CompactDiscardReason | None = None
    result: CompactResult | None = None
    # 换入后原样保留的尾部消息条数。
    messages_retained: int = 0


def splice_ready(
    registry: BackgroundCompactRegistry,
    namespace: str,
    messages: Sequence[BaseMessage],
    *,
    state: dict[str, Any],
    skill_registry: Any,
    model_id: str,
    context_window: int,
    context_tokens: int | None = None,
) -> SpliceOutcome | None:
    """安全点换入：没有就绪任务返回 ``None``；校验不过则丢弃并带回原因，历史不动。"""
    job = registry.take_ready(namespace)
    if job is None:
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


def splice_job(
    registry: BackgroundCompactRegistry,
    job: CompactJob,
    messages: Sequence[BaseMessage],
    *,
    state: dict[str, Any],
    skill_registry: Any,
    model_id: str,
    context_window: int,
    context_tokens: int | None = None,
) -> SpliceOutcome | None:
    """校验已取走的就绪任务，按当前 state 补上附件并拼出换入后的历史。

    ``context_tokens`` 是节点入口按 ``messages`` 算的整段用量（含 system 与工具），换入前后的 token 数以它为准。
    """
    if job.result is None:
        return None
    reason = validate_snapshot(job.snapshot, messages, model_id=model_id, context_window=context_window)
    if reason is not None:
        registry.discard(job, reason)
        return SpliceOutcome(job=job, messages=None, discard_reason=reason)
    ratio = resolve_ratio(state, model_id, job.namespace)
    result = with_current_attachments(job.result, state, skill_registry, ratio)
    snapshot = job.snapshot
    tail = messages[snapshot.cut :]
    spliced = build_spliced_messages(result, tail)
    result = with_spliced_context_tokens(result, messages, spliced, context_tokens, ratio)
    # 切点在启动时已按预算选定；在途新增的消息没有被摘要，只能原样保留，留给下一次后台整理。
    grown = messages[max(snapshot.cut, snapshot.message_count) :] if snapshot.message_count else []
    logger.info(
        "Background compaction spliced | ns=%s id=%s retained=%d grown_in_flight=%d grown_tokens=%d after=%d",
        job.namespace,
        snapshot.compaction_id,
        len(tail),
        len(grown),
        summed_message_tokens(grown, ratio),
        result.tokens_after,
    )
    return SpliceOutcome(job=job, messages=spliced, result=result, messages_retained=len(tail))


def with_spliced_context_tokens(
    result: CompactResult,
    messages: Sequence[BaseMessage],
    spliced: Sequence[BaseMessage],
    context_tokens: int | None,
    ratio: float = TOKEN_ESTIMATE_DEFAULT_RATIO,
) -> CompactResult:
    """换入前后都按整段上下文计：尾部与固定开销不算进去会让摘要卡片与硬线判断都偏小。

    消息估算按会话校准比例 *ratio* 换算（与同步压缩同口径）；没有可靠用量时退回只算消息的估算。
    """
    before = (
        int(context_tokens) if context_tokens and context_tokens > 0 else scaled_estimate_tokens(list(messages), ratio)
    )
    return dataclasses.replace(
        result,
        tokens_before=before,
        tokens_after=context_tokens_after(before, messages, spliced, ratio),
    )


def with_current_attachments(
    result: CompactResult,
    state: dict[str, Any],
    skill_registry: Any,
    ratio: float = TOKEN_ESTIMATE_DEFAULT_RATIO,
) -> CompactResult:
    """摘要正文不变，附件与技能运行态按换入时的 state 重新生成（非阻断式上下文压缩设计 §4.4）。"""
    attachments = post_compact_attachments(state, skill_registry)
    head = [result.summary_msg] if result.summary_msg is not None else []
    return dataclasses.replace(
        result,
        attachments=attachments,
        skill_runtime_state=skill_runtime_state(state),
        tokens_after=scaled_estimate_tokens([*head, *attachments], ratio),
    )


def background_compact_eligible(*, surface: str | None, unattended: bool, standalone: bool) -> bool:
    """没有前端认领结果的轮次（渠道 headless、无人值守 / 宿主后台唤醒）与子代理、带记忆 Fork
    不在 P0 范围：都走同步压缩（§4.8）。"""
    return standalone and not unattended and not is_remote_surface(surface)


def soft_threshold_tokens(context_window: int, hard_ratio: float) -> int:
    return int(context_window * background_soft_ratio(hard_ratio))


def in_background_band(tokens: int, *, context_window: int, hard_ratio: float) -> bool:
    """用量在软线与硬线之间：该启动后台任务、且节点不必等待。"""
    hard = get_autocompact_threshold(context_window, hard_ratio)
    return soft_threshold_tokens(context_window, hard_ratio) <= tokens < hard


async def summarize_prefix(
    messages: Sequence[BaseMessage],
    cut: int,
    engine: LLMEngine,
    call: SummaryCall,
    retry_backoff: tuple[float, ...] | None = BACKGROUND_COMPACT_RETRY_BACKOFF_SECONDS,
    *,
    consolidate: bool = False,
) -> CompactResult:
    """只摘要 ``messages[:cut]``：主前缀与独立请求都只发切点之前（``prefix_only_call``）。

    后台整理瞬时错误不重试；硬线处的切点整理传 ``None`` 走默认守护重试（主循环反正在等它）。
    切点前的历史以旧摘要开头时增量追加、超预算合并；*consolidate*（手动压缩）一律合并。
    回复里没有可用正文时抛 ``EmptySummaryError``，由调用方按失败处理。
    """
    plan = plan_for_history(messages[:cut], call.context_window, call.estimate_ratio, consolidate=consolidate)
    background_call = dataclasses.replace(prefix_only_call(call, messages, cut), retry_backoff=retry_backoff, plan=plan)
    inp = prepare_summary_input(
        list(messages[:cut]),
        call.context_window,
        thread_id=call.thread_id,
        model_id=call.model_id,
    )
    reply = await request_summary(inp, engine, background_call)
    # 附件不在这里生成：换入时按当时的 state 补（``with_current_attachments``）。
    return assemble_compact_result(reply, [], [], inp=inp, call=background_call, messages_compacted=cut)


def start_background_compact(
    registry: BackgroundCompactRegistry,
    namespace: str,
    messages: Sequence[BaseMessage],
    *,
    state: dict[str, Any],
    engine: LLMEngine,
    model_id: str,
    context_window: int,
    hard_ratio: float,
    tokens_before: int,
    config: Any = None,
    main_prefix: MainPrefixRequest | None = None,
    owner: str | None = None,
    tail_cap: int | None = None,
) -> CompactJob | None:
    """选切点、记快照并启动后台任务；已有任务、已熔断或没有可用切点时返回 ``None``。

    ``tail_cap`` 收紧保留尾部的预算（手动压缩用，见 ``select_cut``）；``None`` 只按窗口比例。
    自动整理（无 ``tail_cap``）换入后落在 ``background_target_ratio``，给软线留出余量；手动压缩仍以软线为落点。
    自动整理还从尾部预算里扣掉最近一次迭代的量：摘要期间主循环照常工作，这部分在途增长换入时只能原样保留；
    预算扣到 0 为止（仍保留最后一次迭代），只会多压、不会导致什么都不压。手动压缩启动后本轮即结束，不留。
    ``state`` 只在这里同步读取（子代理身份、轮次），后台任务不持有它；附件在换入时按当时的 state 生成。
    """
    if registry.get(namespace) is not None:
        return None
    if registry.failure_count(namespace) >= MAX_CONSECUTIVE_COMPACT_FAILURES:
        return None
    frozen_messages = list(messages)
    ratio = resolve_ratio(state, model_id, namespace)
    manual = tail_cap is not None
    growth = 0 if manual else last_iteration_tokens(frozen_messages, ratio)
    cut = select_cut(
        frozen_messages,
        context_window=context_window,
        soft_ratio=background_soft_ratio(hard_ratio) if manual else background_target_ratio(hard_ratio),
        reserved_tokens=COMPACT_SPLICE_RESERVED_TOKENS + growth,
        tail_cap=tail_cap,
        fixed_tokens=fixed_overhead_tokens(tokens_before, frozen_messages, ratio),
        ratio=ratio,
    )
    if cut is None:
        return None
    snapshot = take_snapshot(frozen_messages, cut, model_id=model_id, context_window=context_window)
    call = summary_call_for(
        state,
        model_id=model_id,
        context_window=context_window,
        tokens_before=tokens_before,
        config=config,
        main_prefix=main_prefix,
    )
    job = registry.start(
        namespace,
        snapshot,
        partial(summarize_prefix, frozen_messages, cut, engine, call, consolidate=manual),
        owner=owner,
    )
    if job is not None:
        # 轮后送达按最后一次节点入口的历史算换入后的用量；节点还没记过时以启动时为准。
        job.latest_messages, job.latest_tokens = frozen_messages, tokens_before
    return job
