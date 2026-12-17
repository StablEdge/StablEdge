"""OpenAI Chat Completions chunk → Anthropic 风格统一事件流。

输入：来自 ``llm_stream_parser`` 的 ``chat.completion.chunk`` 形态原始事件。
输出：Anthropic 风格 ``message_start`` / ``content_block_*`` / ``message_delta``
/ ``message_stop`` 等事件序列（与 ``general_messages`` SSE 形态一致），下游
``messages_application_service`` 的 ``/v1/messages`` SSE 序列化可直接消费。

事件构造 helpers（开 / 关 block、构造 message_start / message_delta）放在
``stream_event_builders.py`` 中，本模块保留主流程判断逻辑。
"""

from __future__ import annotations

from typing import Any, Iterable

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import RetryableProviderException
from stabledge_mh.domain.models.llm_result import LlmStreamEvent

from .constants import (
    CHOICE_KEY_DELTA,
    CHOICE_KEY_FINISH_REASON,
    CHOICE_KEY_MESSAGE,
    MSG_EVENT_ERROR,
    MSG_EVENT_MESSAGE_STOP,
    MSG_KEY_REASONING_CONTENT,
    MSG_KEY_REFUSAL,
    RESPONSE_KEY_CHOICES,
    RESPONSE_KEY_ID,
    RESPONSE_KEY_MODEL,
    RESPONSE_KEY_USAGE,
    SSE_INTERNAL_DONE_KEY,
    SSE_INTERNAL_INVALID_JSON_KEY,
    SSE_INTERNAL_NON_DICT_KEY,
    SSE_INTERNAL_RAW_KEY,
)
from .stream_event_builders import (
    StreamConversionState,
    build_message_delta_event,
    build_message_start_event,
    close_all_blocks,
    close_thinking_if_open,
    emit_text_delta,
    emit_thinking_delta,
    emit_tool_call_delta,
)

DELTA_KEY_CONTENT = "content"
DELTA_KEY_ROLE = "role"
DELTA_KEY_TOOL_CALLS = "tool_calls"
DELTA_KEY_REASONING_CONTENT = MSG_KEY_REASONING_CONTENT
DELTA_KEY_REASONING = "reasoning"
DELTA_KEY_REFUSAL = MSG_KEY_REFUSAL

# Re-export so adapter can import StreamConversionState from one place.
__all__ = ["StreamConversionState", "handle", "finalize"]


def handle(
    event_type: str,
    data: dict[str, Any],
    state: StreamConversionState,
) -> Iterable[LlmStreamEvent]:
    """单个 chunk → 0+ 个 Anthropic 风格事件。"""
    if data.get(SSE_INTERNAL_DONE_KEY) is True:
        # ``data: [DONE]``: the upstream ended the stream on purpose.
        state.done_seen = True
        return
    if event_type == MSG_EVENT_ERROR or isinstance(data.get("error"), dict):
        yield LlmStreamEvent(event_type=MSG_EVENT_ERROR, data=data)
        return
    # 上游 SSE chunk JSON 解析失败 / 非 dict 体；统一上抛 error 事件，避免静默吞掉。
    if (
        data.get(SSE_INTERNAL_INVALID_JSON_KEY) is True
        or data.get(SSE_INTERNAL_NON_DICT_KEY) is True
    ):
        yield LlmStreamEvent(
            event_type=MSG_EVENT_ERROR,
            data={
                "error": {
                    "type": "upstream_sse_invalid",
                    "message": "openai chat completions SSE chunk is not a valid JSON object",
                    "raw": data.get(SSE_INTERNAL_RAW_KEY),
                }
            },
        )
        return
    if state.completed:
        return
    yield from _handle_chunk(data, state)


def finalize(state: StreamConversionState) -> Iterable[LlmStreamEvent]:
    """迭代结束后兜底 emit ``message_delta`` + ``message_stop``。

    覆盖两种边界情形：
      * 上游未启用 ``stream_options.include_usage`` 时，只有 finish_reason chunk，
        没有携带 usage 的尾 chunk —— ``handle`` 内部循环结束后 ``finish_pending``
        仍为 True，由本函数 emit 无 usage 的关闭事件序列。
      * 上游既无 finish_reason 也无 ``[DONE]``（断流）时，不补发正常结束，
        抛可重试的 PROVIDER_UPSTREAM_DISCONNECTED，由调用方按断流上报（P-040d）。
    """
    if state.completed:
        return
    if state.last_finish_reason is None and not state.done_seen:
        # Neither finish_reason nor [DONE]: the connection dropped. Never close
        # it as a normal end; the caller reports a retryable disconnect.
        raise RetryableProviderException(
            message="upstream stream ended without finish_reason or [DONE]",
            code=ErrorCodeEnum.PROVIDER_UPSTREAM_DISCONNECTED,
        )
    if not state.started:
        yield build_message_start_event(state)
        state.started = True
    if not state.blocks_closed:
        yield from close_all_blocks(state)
        state.blocks_closed = True
    yield build_message_delta_event(state, None)
    yield LlmStreamEvent(event_type=MSG_EVENT_MESSAGE_STOP, data={})
    state.completed = True
    state.finish_pending = False


# ---------------------------------------------------------------------------
# 内部
# ---------------------------------------------------------------------------
def _handle_chunk(
    data: dict[str, Any],
    state: StreamConversionState,
) -> Iterable[LlmStreamEvent]:
    """单个 chunk 主流程：维护 message_start 哨兵、聚合 delta、关闭 block。

    Azure OpenAI 流式首包可能是 ``prompt_filter_results`` / 速率元数据等
    ``choices=[]`` 且 ``id``/``model`` 为空字符串的过渡 chunk。这种 chunk
    不应触发 ``message_start``，否则 ``message.id`` / ``message.model`` 会
    被永久写成 ``null``（无法回填）。本函数对「无 choices、无 usage、无
    可用 id」的 chunk 只更新 state，不 emit 事件。
    """
    _update_state_identity(data, state)

    choices = data.get(RESPONSE_KEY_CHOICES)
    has_choices = isinstance(choices, list) and bool(choices)
    usage_payload = data.get(RESPONSE_KEY_USAGE)
    has_usage = isinstance(usage_payload, dict)

    if not state.started:
        # 延迟 message_start：等到第一个携带真实内容（choices / usage）
        # 或已经把 response_id 累积起来的 chunk，确保 message.id 不会为 null。
        if not (has_choices or has_usage or state.response_id is not None):
            return
        state.started = True
        yield build_message_start_event(state)

    if has_choices:
        choice = choices[0]
        if isinstance(choice, dict):
            delta = choice.get(CHOICE_KEY_DELTA) or choice.get(CHOICE_KEY_MESSAGE) or {}
            if isinstance(delta, dict):
                yield from _emit_block_events(delta, state)
            finish_reason = choice.get(CHOICE_KEY_FINISH_REASON)
            if finish_reason is not None:
                raw_reason = str(finish_reason)
                state.last_finish_reason = dict(state.finish_reason_map).get(raw_reason, raw_reason)

    # finish_reason 到达时关闭所有 block，但 message_delta + message_stop 延后到
    # usage chunk 到达或迭代结束，以便携带最终 usage（OpenAI Chat Completions 把
    # usage 放在 ``choices=[]`` 的尾 chunk 上发送）。
    if state.last_finish_reason is not None and not state.blocks_closed:
        yield from close_all_blocks(state)
        state.blocks_closed = True
        state.finish_pending = True

    if state.finish_pending and has_usage and not state.completed:
        yield build_message_delta_event(state, usage_payload)
        yield LlmStreamEvent(event_type=MSG_EVENT_MESSAGE_STOP, data={})
        state.completed = True
        state.finish_pending = False


def _update_state_identity(data: dict[str, Any], state: StreamConversionState) -> None:
    """累积 response_id / model；只在首次出现时写入。"""
    chunk_id = data.get(RESPONSE_KEY_ID)
    chunk_model = data.get(RESPONSE_KEY_MODEL)
    if isinstance(chunk_id, str) and chunk_id and state.response_id is None:
        state.response_id = chunk_id
    if isinstance(chunk_model, str) and chunk_model and state.model is None:
        state.model = chunk_model


def _emit_block_events(
    delta: dict[str, Any],
    state: StreamConversionState,
) -> Iterable[LlmStreamEvent]:
    """根据 delta 内容分别开 / 续 thinking / text / tool_use 三类 block。"""
    role = delta.get(DELTA_KEY_ROLE)
    if isinstance(role, str) and role:
        state.role = role

    reasoning_text = _extract_reasoning_text(delta)
    if reasoning_text:
        yield from emit_thinking_delta(reasoning_text, state)

    content_text = _extract_content_text(delta)
    if not content_text:
        refusal = delta.get(DELTA_KEY_REFUSAL)
        if isinstance(refusal, str) and refusal:
            content_text = refusal
    if content_text:
        yield from close_thinking_if_open(state)
        yield from emit_text_delta(content_text, state)

    tool_calls = delta.get(DELTA_KEY_TOOL_CALLS)
    if isinstance(tool_calls, list) and tool_calls:
        yield from close_thinking_if_open(state)
        for tool_delta in tool_calls:
            if isinstance(tool_delta, dict):
                yield from emit_tool_call_delta(tool_delta, state)


def _extract_reasoning_text(delta: dict[str, Any]) -> str:
    """从 delta 中提取 reasoning 文本（兼容 ``reasoning_content`` / ``reasoning``）。"""
    for key in (DELTA_KEY_REASONING_CONTENT, DELTA_KEY_REASONING):
        value = delta.get(key)
        if isinstance(value, str) and value:
            return value
    return ""


def _extract_content_text(delta: dict[str, Any]) -> str:
    """从 delta 中提取主体文本。``content`` 可能是 str 或 list[block]。"""
    value = delta.get(DELTA_KEY_CONTENT)
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        parts: list[str] = []
        for item in value:
            if isinstance(item, dict) and item.get("type") in {"text", "output_text"}:
                parts.append(str(item.get("text") or ""))
            elif item is not None and not isinstance(item, dict):
                parts.append(str(item))
        return "".join(parts)
    return ""
