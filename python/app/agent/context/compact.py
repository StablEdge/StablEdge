"""Summarize old messages and rebuild bounded post-compact context."""

from __future__ import annotations

import dataclasses
import logging
from hashlib import sha256
from typing import Any

from app.agent.context.audit import record_compaction
from app.agent.context.compact_attachments import (
    build_harness_checkpoint_message,
    post_compact_attachments,
    skill_runtime_state,
)
from app.agent.context.compact_constants import (
    COMPACT_PAYLOAD_ATTACHMENTS_TEXT,
    COMPACT_PAYLOAD_CACHE_EPOCH,
    COMPACT_PAYLOAD_CONTEXT_WINDOW,
    COMPACT_PAYLOAD_MESSAGES_BEFORE,
    COMPACT_PAYLOAD_MESSAGES_COMPACTED,
    COMPACT_PAYLOAD_REASON,
    COMPACT_PAYLOAD_SKILL_RUNTIME_STATE,
    COMPACT_PAYLOAD_SUMMARY_TEXT,
    COMPACT_PAYLOAD_TOKENS_AFTER,
    COMPACT_PAYLOAD_TOKENS_BEFORE,
    CUSTOM_EVENT_COMPACT_DONE,
    CUSTOM_EVENT_COMPACT_FAILED,
    CUSTOM_EVENT_COMPACT_STARTED,
    HARNESS_CHECKPOINT_MARKER,
    SUMMARY_HANDOFF_PREFIX,
)
from app.agent.context.compact_main_prefix import MainPrefixRequest
from app.agent.context.compact_result import (
    CompactResult,
    build_post_compact_messages,
    build_spliced_messages,
    compact_done_payload,
)
from app.agent.context.compact_summary import (
    COMPACT_SUMMARY_RUN_TAG,
    SUMMARY_PATH_MAIN_PREFIX,
    SUMMARY_PATH_STANDALONE,
    SummaryCall,
    SummaryInput,
    SummaryReply,
    _subagent_fields,
    prepare_summary_input,
    request_summary,
    summary_call_for,
    summary_request_messages,
)
from app.agent.context.compact_summary import (
    strip_images_from_messages as _strip_images_from_messages,
)
from app.agent.context.compact_summary_text import compose_summary_text, plan_for_history, summary_diagnostics
from app.agent.context.compact_tokens import calibration_diagnostics, context_tokens_after
from app.agent.context.config import (
    DEFAULT_CONTEXT_WINDOW,
    MAX_CONSECUTIVE_COMPACT_FAILURES,
    SUMMARY_REQUEST_MAX_MESSAGES,
)
from app.agent.context.microcompact import largest_tool_result
from app.agent.context.tokens import estimate_messages_tokens, scaled_estimate_tokens
from app.agent.context.tool_turns import trim_to_budget
from app.llm.engine import LLMEngine
from app.primitives.messages import BaseMessage, HumanMessage

# 常量、附件与结果形态拆到 compact_constants / compact_attachments / compact_result；这里重导出，既有调用方不变。
__all__ = [
    "CompactResult",
    "COMPACT_PAYLOAD_ATTACHMENTS_TEXT",
    "COMPACT_PAYLOAD_CACHE_EPOCH",
    "COMPACT_PAYLOAD_CONTEXT_WINDOW",
    "COMPACT_PAYLOAD_MESSAGES_BEFORE",
    "COMPACT_PAYLOAD_MESSAGES_COMPACTED",
    "COMPACT_PAYLOAD_REASON",
    "COMPACT_PAYLOAD_SKILL_RUNTIME_STATE",
    "COMPACT_PAYLOAD_SUMMARY_TEXT",
    "COMPACT_PAYLOAD_TOKENS_AFTER",
    "COMPACT_PAYLOAD_TOKENS_BEFORE",
    "COMPACT_SUMMARY_RUN_TAG",
    "CUSTOM_EVENT_COMPACT_DONE",
    "CUSTOM_EVENT_COMPACT_FAILED",
    "CUSTOM_EVENT_COMPACT_STARTED",
    "HARNESS_CHECKPOINT_MARKER",
    "SUMMARY_HANDOFF_PREFIX",
    "SUMMARY_PATH_MAIN_PREFIX",
    "SUMMARY_PATH_STANDALONE",
    "_strip_images_from_messages",
    "_subagent_fields",
    "build_harness_checkpoint_message",
    "build_post_compact_messages",
    "build_spliced_messages",
    "compact_done_payload",
    "summary_call_for",
]

logger = logging.getLogger(__name__)


async def compact_conversation(
    messages: list[BaseMessage],
    engine: LLMEngine,
    state: dict[str, Any],
    skill_registry: Any = None,
    *,
    model_id: str,
    context_window: int = DEFAULT_CONTEXT_WINDOW,
    context_tokens_before: int | None = None,
    config: Any = None,
    main_prefix: MainPrefixRequest | None = None,
) -> CompactResult:
    """同步压缩：摘要整段历史；失败时返回脱水后的真实历史供保守降级。

    失败熔断按会话计数，由调用方写回 state ``compact_failure_count``（不再有模块级计数，
    后台任务并发时不会跨会话串扰）。``config`` 只用于守护重试与 usage 事件路由。
    带 ``main_prefix`` 时先沿用主请求前缀求摘要，不可用再走独立摘要请求。
    """
    call = summary_call_for(state, model_id=model_id, context_window=context_window, tokens_before=0, config=config)
    tokens_before = (
        max(1, int(context_tokens_before))
        if context_tokens_before is not None
        else scaled_estimate_tokens(messages, call.estimate_ratio)
    )
    # 整段同步压缩是兜底：有旧摘要时一律合并，借机把增量段收拢。
    plan = plan_for_history(messages, context_window, call.estimate_ratio, consolidate=True)
    call = dataclasses.replace(call, tokens_before=tokens_before, main_prefix=main_prefix, plan=plan)
    logger.info(
        "Starting compaction: %d messages, ~%d estimated tokens (model=%s, window=%d, ratio=%.3f)",
        len(messages),
        tokens_before,
        model_id,
        context_window,
        call.estimate_ratio,
    )
    inp = prepare_summary_input(messages, context_window, thread_id=call.thread_id, model_id=model_id)
    try:
        # 压缩失败的代价是保守降级，独立请求经守护重试器消化瞬时错误。
        reply = await request_summary(inp, engine, call)
        return assemble_compact_result(
            reply,
            post_compact_attachments(state, skill_registry),
            skill_runtime_state(state),
            inp=inp,
            call=call,
            messages_compacted=len(messages),
            compacted_messages=messages,
        )
    except Exception as e:  # 含 EmptySummaryError：回复里没有可用摘要，同样保守降级。
        return _failed_result(e, messages, inp, call, state)


def _failed_result(
    error: Exception,
    messages: list[BaseMessage],
    inp: SummaryInput,
    call: SummaryCall,
    state: dict[str, Any],
) -> CompactResult:
    failures = int(state.get("compact_failure_count", 0) or 0) + 1
    summary_messages = summary_request_messages(inp, call.capability)
    summary_request_tokens = estimate_messages_tokens(summary_messages)
    worst_id, worst_len = largest_tool_result(messages)
    logger.error(
        "Compaction LLM call failed (%d/%d): %s | tokens_before=%d "
        "summary_request_tokens=%d char_budget=%d dehydrated_tool_results=%d "
        "largest_tool_result=(id=%s, chars=%d)",
        failures,
        MAX_CONSECUTIVE_COMPACT_FAILURES,
        error,
        call.tokens_before,
        summary_request_tokens,
        inp.char_budget,
        inp.dehydrated,
        worst_id or "n/a",
        worst_len,
    )
    # 不用低质量 fallback 静默替换历史：返回脱水后的真实历史（保留近期上下文）让调用方保守降级。
    conservative = _conservative_reduce(inp.micro_messages, inp.char_budget)
    tokens_after = context_tokens_after(call.tokens_before, messages, conservative, call.estimate_ratio)
    record_compaction(
        thread_id=call.thread_id,
        model_key=call.model_id,
        success=False,
        failure_reason=str(error),
        messages_compacted=len(messages),
        tokens_before=call.tokens_before,
        tokens_after=tokens_after,
        diagnostics={
            "error_type": type(error).__name__,
            "consecutive_failures": failures,
            "summary_request_tokens": summary_request_tokens,
            "char_budget": inp.char_budget,
            "dehydrated_tool_results": inp.dehydrated,
            "largest_tool_result_id": worst_id or "",
            "largest_tool_result_chars": worst_len,
            "context_window": call.context_window,
            "summary_request_message_count": len(summary_messages),
            **calibration_diagnostics(call.tokens_before, messages, call.estimate_ratio),
        },
    )
    return CompactResult(
        failed=True,
        failure_reason=str(error),
        conservative_messages=conservative,
        messages_compacted=len(messages),
        tokens_before=call.tokens_before,
        tokens_after=tokens_after,
    )


def assemble_compact_result(
    reply: SummaryReply,
    attachments: list[BaseMessage],
    runtime_state: list[dict[str, object]],
    *,
    inp: SummaryInput,
    call: SummaryCall,
    messages_compacted: int,
    compacted_messages: list[BaseMessage] | None = None,
) -> CompactResult:
    """把摘要回复组装成 summary + attachments，并写压缩审计。

    同步压缩传 ``compacted_messages``（被整段替换的历史）：压缩后的 token 按整段上下文计，含 system 与工具。
    后台压缩不传，换入时再按当时的历史重算（``background_compact.with_spliced_context_tokens``）。

    附件由调用方按 state 生成（``compact_attachments``）；后台压缩这里不带附件，换入时再按当时的 state 补。
    摘要正文由模型写出、可能复述分段标签，转义后再放进消息与 payload：下一轮前端原样重建，不会被当成系统分段。
    没有分界消息：前端重建不出它，发给模型会让下一轮的缓存前缀从第一条就不一致（设计 §4.6）。
    """
    plan = reply.plan or call.summary_plan
    summary_text, applied = compose_summary_text(reply.raw_text, plan)
    summary_user = HumanMessage(content=SUMMARY_HANDOFF_PREFIX + summary_text)
    ratio = call.estimate_ratio
    tokens_after = (
        scaled_estimate_tokens([summary_user, *attachments], ratio)
        if compacted_messages is None
        else context_tokens_after(call.tokens_before, compacted_messages, [summary_user, *attachments], ratio)
    )
    summary_sha = sha256(summary_text.encode("utf-8")).hexdigest()
    logger.info(
        "Compaction complete: %d messages -> summary + %d attachments (~%d -> ~%d tokens) "
        "| summary_chars=%d summary_sha256=%s path=%s",
        messages_compacted,
        len(attachments),
        call.tokens_before,
        tokens_after,
        len(summary_text),
        summary_sha,
        reply.path,
    )
    record_compaction(
        thread_id=call.thread_id,
        model_key=call.model_id,
        success=True,
        # 摘要正文只用于会话续跑，不复制到可选 dev audit 数据库。
        summary_text="",
        messages_compacted=messages_compacted,
        tokens_before=call.tokens_before,
        tokens_after=tokens_after,
        diagnostics={
            "attachments": len(attachments),
            "char_budget": inp.char_budget,
            "dehydrated_tool_results": inp.dehydrated,
            "context_window": call.context_window,
            "summary_request_message_count": len(inp.prep) + 2,
            "summary_chars": len(summary_text),
            "summary_sha256": summary_sha,
            "summary_path": reply.path,
            **summary_diagnostics(plan, applied, summary_text, ratio),
            **calibration_diagnostics(call.tokens_before, compacted_messages, ratio),
        },
    )
    return CompactResult(
        summary_msg=summary_user,
        attachments=attachments,
        summary_text=summary_text,
        messages_compacted=messages_compacted,
        tokens_before=call.tokens_before,
        tokens_after=tokens_after,
        skill_runtime_state=runtime_state,
    )


def _conservative_reduce(
    messages: list[BaseMessage],
    max_chars: int,
) -> list[BaseMessage]:
    """Keep recent whole tool turns when compaction fails."""
    result = trim_to_budget(
        messages,
        max_chars=max_chars,
        max_messages=SUMMARY_REQUEST_MAX_MESSAGES,
    )
    if result.dropped_turns:
        logger.warning(
            "Conservative reduction after compaction failure: %d -> %d messages "
            "(%d whole turns dropped, %d of them tool turns)",
            len(messages),
            len(result.messages),
            result.dropped_turns,
            result.dropped_tool_turns,
        )
    return result.messages
