"""统一 Messages ↔ 统一 LLM Domain Model 桥接（application 层 converter）。

职责：
  * ``messages_request_to_llm_request``: ``MessagesRequest`` → ``LlmRequest``
  * ``llm_result_to_messages_result``: ``LlmResult`` → ``MessagesResult``
  * ``llm_stream_to_messages_stream_events``: ``LlmStreamResult.events``
    （``LlmStreamEvent`` 流）→ Anthropic Messages SSE 风格 JSON 字符串流

设计前提：``LlmRequest`` / ``LlmResult`` 与 Anthropic Messages API 1:1 对齐
（见 ``app/domain/models/llm_request.py``），故 messages ↔ unified-llm 的转换
**只是字段拷贝**，不做协议层语义重写。真正的 wire-format 转换（如 messages →
chat completions）位于 provider 内部的 builder/parser。
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

from stabledge_mh.domain.models.llm_request import LlmRequest
from stabledge_mh.domain.models.llm_result import LlmResult, LlmStreamEvent, LlmStreamResult, LlmUsage
from stabledge_mh.domain.models.messages_request import MessagesRequest
from stabledge_mh.domain.models.messages_result import MessagesResult
from stabledge_mh.services.cache_usage import (
    USAGE_KEY_CACHE_CREATION_1H,
    USAGE_KEY_CACHE_CREATION_SPLIT,
    USAGE_KEY_CACHE_REPORTED,
    cache_creation_1h_from_payload,
    cache_creation_split_object,
    cache_fields_reported,
    cache_usage_from_payload,
)

USAGE_KEY_INPUT_TOKENS = "input_tokens"
USAGE_KEY_OUTPUT_TOKENS = "output_tokens"
USAGE_KEY_TOTAL_TOKENS = "total_tokens"
USAGE_KEY_CACHE_CREATION = "cache_creation_input_tokens"
USAGE_KEY_CACHE_READ = "cache_read_input_tokens"
USAGE_KEY_REASONING = "reasoning_tokens"
# 仅用于响应解析端的 wire 兼容（部分 vendor 仍在 SSE 顶层用 thinking_tokens
# / thoughts_tokens 字面量回传）。canonical 名永远是 ``reasoning_tokens``。
USAGE_KEY_REASONING_LEGACY_ALIASES: tuple[str, ...] = (
    "thinking_tokens",
    "thoughts_tokens",
)

# OpenAI Chat Completions / Responses 把 reasoning 细分放在嵌套 details 对象里：
#   usage.completion_tokens_details.reasoning_tokens -> reasoning_tokens
#   usage.output_tokens_details.reasoning_tokens     -> reasoning_tokens
# 桥接到 sink 时必须扁平化，否则 ``MessagesApplicationService._stream_and_record``
# 的 ``record_text_usage`` 计费侧会把 reasoning 漏算。cache 的嵌套形态由
# ``app.services.cache_usage.cache_usage_from_payload`` 统一处理。
USAGE_KEY_COMPLETION_DETAILS = "completion_tokens_details"
USAGE_KEY_OUTPUT_DETAILS = "output_tokens_details"

EVENT_PAYLOAD_TYPE_KEY = "type"


def messages_request_to_llm_request(
    request: MessagesRequest,
    *,
    default_max_tokens: int | None,
) -> LlmRequest:
    """``MessagesRequest`` → ``LlmRequest``。

    ``max_tokens`` 语义：
      * 请求显式提供 -> 透传
      * 否则 -> 使用 ``default_max_tokens``（由 model registry 默认值）
      * 两者都是 ``None`` -> 保持 ``None``，由 builder 按协议处理（P-036b）

    其他字段直接拷贝，不在 application 层做语义重写；provider 层 builder
    会根据上游协议二次过滤。
    """
    raw_max_tokens = request.max_tokens if request.max_tokens is not None else default_max_tokens
    resolved_max_tokens = int(raw_max_tokens) if raw_max_tokens is not None else None
    return LlmRequest(
        trace_id=request.trace_id,
        request_id=request.request_id,
        model=request.model,
        messages=list(request.messages),
        max_tokens=resolved_max_tokens,
        system=request.system,
        tools=list(request.tools) if request.tools is not None else None,
        tool_choice=request.tool_choice,
        thinking=dict(request.thinking) if request.thinking is not None else None,
        reasoning_effort=request.reasoning_effort,
        temperature=request.temperature,
        top_p=request.top_p,
        stop_sequences=list(request.stop_sequences) if request.stop_sequences else None,
        metadata=dict(request.metadata) if request.metadata is not None else None,
        cache_control=dict(request.cache_control) if request.cache_control is not None else None,
        prompt_cache_key=request.prompt_cache_key,
        stream=bool(request.stream) if request.stream is not None else False,
    )


def llm_result_to_messages_result(result: LlmResult) -> MessagesResult:
    """``LlmResult`` → ``MessagesResult``。

    映射规则：
      * ``LlmResult.content`` (Anthropic blocks) → ``MessagesResult.content``
      * ``LlmResult.usage`` (``LlmUsage``) → Claude-style ``usage`` dict
      * ``LlmResult.metadata``                   → ``MessagesResult.metadata``

    ``total_tokens`` 在 unified ``LlmUsage`` 中未存储；由 ``input + output``
    汇总，与 Anthropic 公开响应字段对齐。
    """
    usage = _llm_usage_to_claude_usage(result.usage)
    metadata = dict(result.metadata) if result.metadata else {}
    return MessagesResult(
        message_id=result.message_id,
        type=result.type,
        role=result.role,
        content=list(result.content),
        provider=result.provider,
        model=result.model,
        usage=usage,
        stop_reason=result.stop_reason,
        stop_sequence=result.stop_sequence,
        raw_response=dict(result.raw_response) if result.raw_response else None,
        metadata=metadata,
    )


async def llm_stream_to_messages_stream_events(
    stream_result: LlmStreamResult,
    *,
    usage_sink: dict[str, int],
) -> AsyncIterator[str]:
    """``LlmStreamResult.events`` → Anthropic Messages SSE JSON 字符串流。

    每个 ``LlmStreamEvent`` 序列化为 ``{"type": event_type, **data}`` JSON 字符串，
    与 ``MessagesApplicationService._stream_and_record`` 的 ``data: <payload>\\n\\n``
    外壳契合。

    ``usage_sink`` 用于回写最终 token 汇总（``message_start.message.usage`` 与
    ``message_delta.usage`` 携带），供 ``_stream_and_record`` 计费收尾使用；多帧
    之间按**非递减**语义合并（见 ``merge_usage_non_decreasing``），上游"finish
    chunk + usage chunk"分两次发送、或后一帧带零值时都不会把已知读数打回 0。

    wire 上的 ``usage`` 统一改写为 canonical 六键（见 ``canonical_usage_from_payload``）：
    OpenAI 系上游只把 cache / reasoning 放在嵌套 details 里，历史上 wire 上就没有
    ``cache_read_input_tokens`` / ``reasoning_tokens``，DAB 等下游按 Anthropic 键读取
    时永远拿到 0；同时 vendor 别名与嵌套 raw 值不再下发——它们不会被
    ``rewrite_sse_usage`` 缩放，会把计费倍率直接泄露给下游。
    """
    async for event in stream_result.events:
        _accumulate_usage_into_sink(event, usage_sink)
        yield _serialize_stream_event(_canonicalize_wire_usage(event))


#: wire / sink 共用的 canonical usage 键（Anthropic 命名 + ``total_tokens`` 汇总）。
CANONICAL_USAGE_KEYS: tuple[str, ...] = (
    USAGE_KEY_INPUT_TOKENS,
    USAGE_KEY_OUTPUT_TOKENS,
    USAGE_KEY_TOTAL_TOKENS,
    USAGE_KEY_REASONING,
    USAGE_KEY_CACHE_READ,
    USAGE_KEY_CACHE_CREATION,
)


def canonical_usage_from_payload(usage_payload: dict[str, Any]) -> dict[str, int]:
    """任意 provider 形态的 ``usage`` → canonical 六键（provider 原语义，不做互斥化）。

    规则（顶层扁平键优先，其次 vendor 别名，最后嵌套 details）：

    * ``input_tokens`` ← ``input_tokens`` / ``prompt_tokens``
    * ``output_tokens`` ← ``output_tokens`` / ``completion_tokens``
    * ``reasoning_tokens`` ← 顶层 canonical / ``thinking_tokens`` / ``thoughts_tokens``，
      再回退 ``completion_tokens_details`` / ``output_tokens_details``
    * ``cache_read_input_tokens`` / ``cache_creation_input_tokens`` ← 见
      :func:`app.services.cache_usage.cache_usage_from_payload`（覆盖 Anthropic 顶层、
      ``cached_tokens`` / ``prompt_cache_hit_tokens`` 等 vendor 别名、OpenAI Chat /
      Responses 嵌套 details、Responses ``cache_creation_tokens`` 写入）
    * ``total_tokens`` ← 上游给出的正值；否则 ``input + output``
    * ``cache_creation_1h_input_tokens``（第七键，可缺）← 上游 ``cache_creation``
      拆分对象里的 1h 部分；上游没拆分就不出这个键。wire 上由
      ``_canonicalize_wire_usage`` 换回官方的 ``cache_creation`` 对象。

    注意这里的 input / output 仍是 provider 原语义（OpenAI 系 input 含缓存、output
    含 reasoning）；互斥五轴由 pricing calculator 依据
    ``input_tokens_include_cache`` 在 ``pricing.user_usage`` 中给出。
    """
    out: dict[str, int] = {}
    out[USAGE_KEY_INPUT_TOKENS] = _first_positive(
        usage_payload, (USAGE_KEY_INPUT_TOKENS, "prompt_tokens")
    )
    out[USAGE_KEY_OUTPUT_TOKENS] = _first_positive(
        usage_payload, (USAGE_KEY_OUTPUT_TOKENS, "completion_tokens")
    )
    reasoning = _first_positive(
        usage_payload, (USAGE_KEY_REASONING, *USAGE_KEY_REASONING_LEGACY_ALIASES)
    )
    if reasoning <= 0:
        for details_key in (USAGE_KEY_COMPLETION_DETAILS, USAGE_KEY_OUTPUT_DETAILS):
            details = usage_payload.get(details_key)
            if not isinstance(details, dict):
                continue
            reasoning = _first_positive(
                details, (USAGE_KEY_REASONING, *USAGE_KEY_REASONING_LEGACY_ALIASES)
            )
            if reasoning > 0:
                break
    out[USAGE_KEY_REASONING] = reasoning
    cache_axes = cache_usage_from_payload(usage_payload)
    out[USAGE_KEY_CACHE_READ] = cache_axes[USAGE_KEY_CACHE_READ]
    out[USAGE_KEY_CACHE_CREATION] = cache_axes[USAGE_KEY_CACHE_CREATION]
    total = _safe_int(usage_payload.get(USAGE_KEY_TOTAL_TOKENS))
    if total <= 0:
        total = out[USAGE_KEY_INPUT_TOKENS] + out[USAGE_KEY_OUTPUT_TOKENS]
    out[USAGE_KEY_TOTAL_TOKENS] = total
    one_hour = cache_creation_1h_from_payload(usage_payload)
    if one_hour is not None:
        out[USAGE_KEY_CACHE_CREATION_1H] = min(one_hour, out[USAGE_KEY_CACHE_CREATION])
    return out


def merge_usage_non_decreasing(sink: dict[str, int], observed: dict[str, int]) -> None:
    """把一帧观测到的 canonical usage 并入 sink，逐键取最大值。

    流式 usage 是"终值快照"而非增量：同一键在多帧中只会保持或变大（上游把
    finish chunk 与 usage chunk 分开发送时，前者常带全零 usage）。取最大值即可
    同时覆盖"后帧覆盖前帧"和"零值帧不打回"两种形态。``total_tokens`` 在并入后
    至少补齐到 ``input + output``。
    """
    for key in CANONICAL_USAGE_KEYS:
        value = observed.get(key, 0)
        if value > sink.get(key, 0):
            sink[key] = value
    # The 1h split is present only when the upstream reported one.
    if USAGE_KEY_CACHE_CREATION_1H in observed:
        sink[USAGE_KEY_CACHE_CREATION_1H] = max(
            observed[USAGE_KEY_CACHE_CREATION_1H], sink.get(USAGE_KEY_CACHE_CREATION_1H, 0)
        )
    floor_total = sink.get(USAGE_KEY_INPUT_TOKENS, 0) + sink.get(USAGE_KEY_OUTPUT_TOKENS, 0)
    if sink.get(USAGE_KEY_TOTAL_TOKENS, 0) < floor_total:
        sink[USAGE_KEY_TOTAL_TOKENS] = floor_total


def _usage_payload_of(event: LlmStreamEvent) -> dict[str, Any] | None:
    """取事件携带的 usage dict：``message_start`` 在 ``message.usage``，``message_delta`` 在顶层。"""
    if event.event_type == "message_delta":
        usage_payload = event.data.get("usage")
    elif event.event_type == "message_start":
        message = event.data.get("message")
        usage_payload = message.get("usage") if isinstance(message, dict) else None
    else:
        return None
    return usage_payload if isinstance(usage_payload, dict) else None


def _canonicalize_wire_usage(event: LlmStreamEvent) -> LlmStreamEvent:
    """把事件里的 ``usage`` 改写为 canonical 六键（丢弃 vendor 别名与嵌套 raw 值）。

    与 ``_accumulate_usage_into_sink`` 复用 ``canonical_usage_from_payload``，保证
    wire 与计费 sink 对同一帧给出相同读数。六键全部在
    ``rewrite_sse_usage`` 的缩放集合内。
    """
    usage_payload = _usage_payload_of(event)
    if usage_payload is None:
        return event
    canonical = wire_usage_from_canonical(canonical_usage_from_payload(usage_payload))
    if canonical == usage_payload:
        return event
    if event.event_type == "message_delta":
        return LlmStreamEvent(event_type=event.event_type, data={**event.data, "usage": canonical})
    message = dict(event.data["message"])
    message["usage"] = canonical
    return LlmStreamEvent(event_type=event.event_type, data={**event.data, "message": message})


def wire_usage_from_canonical(canonical: dict[str, int]) -> dict[str, Any]:
    """canonical usage → wire usage：扁平 1h 键换成官方 ``cache_creation`` 拆分对象。

    没有 1h 键（上游没拆分）时原样返回，不出 ``cache_creation``。
    """
    if USAGE_KEY_CACHE_CREATION_1H not in canonical:
        return canonical
    wire: dict[str, Any] = {
        key: value for key, value in canonical.items() if key != USAGE_KEY_CACHE_CREATION_1H
    }
    wire[USAGE_KEY_CACHE_CREATION_SPLIT] = cache_creation_split_object(
        canonical.get(USAGE_KEY_CACHE_CREATION, 0), canonical[USAGE_KEY_CACHE_CREATION_1H]
    )
    return wire


def _serialize_stream_event(event: LlmStreamEvent) -> str:
    """``LlmStreamEvent`` → Anthropic SSE 兼容 JSON 字符串。

    ``LlmStreamEvent.data`` 内部不强制带 ``"type"`` 顶层键（block_start 的 data
    形如 ``{"index": 0, "content_block": {...}}``），下游 Anthropic SSE 客户端
    通过 ``payload.type`` 判定事件类型，因此本函数在 payload 顶层显式注入。
    """
    payload: dict[str, Any] = {EVENT_PAYLOAD_TYPE_KEY: event.event_type}
    for key, value in event.data.items():
        if key == EVENT_PAYLOAD_TYPE_KEY:
            continue
        payload[key] = value
    return json.dumps(payload, ensure_ascii=False)


def _accumulate_usage_into_sink(event: LlmStreamEvent, sink: dict[str, int]) -> None:
    """把 ``message_start`` / ``message_delta`` 携带的 usage 按非递减语义并入 sink。

    ``message_start`` 通常只带 input（Anthropic 形态），先入 sink 可以让客户端中途
    断流时至少保住 input 事实；``message_delta`` 携带终值。

    任一帧带了已知缓存字段（值为 0 也算）就记 ``cache_reported=1``；
    收到过 usage 但始终没带缓存字段记 0。sink 只用于落账，不下发给调用方。
    """
    usage_payload = _usage_payload_of(event)
    if usage_payload is None:
        return
    merge_usage_non_decreasing(sink, canonical_usage_from_payload(usage_payload))
    if cache_fields_reported(usage_payload):
        sink[USAGE_KEY_CACHE_REPORTED] = 1
    else:
        sink.setdefault(USAGE_KEY_CACHE_REPORTED, 0)


def _llm_usage_to_claude_usage(usage: LlmUsage) -> dict[str, int]:
    """``LlmUsage`` → Claude Messages-response style ``usage`` dict。"""
    input_tokens = int(usage.input_tokens)
    output_tokens = int(usage.output_tokens)
    payload: dict[str, int] = {
        USAGE_KEY_INPUT_TOKENS: input_tokens,
        USAGE_KEY_OUTPUT_TOKENS: output_tokens,
        USAGE_KEY_TOTAL_TOKENS: input_tokens + output_tokens,
        USAGE_KEY_REASONING: int(usage.reasoning_tokens),
    }
    if usage.cache_creation_input_tokens:
        payload[USAGE_KEY_CACHE_CREATION] = int(usage.cache_creation_input_tokens)
    if usage.cache_read_input_tokens:
        payload[USAGE_KEY_CACHE_READ] = int(usage.cache_read_input_tokens)
    # Parsers keep the upstream ``cache_creation`` split in ``raw_usage``.
    one_hour = cache_creation_1h_from_payload(usage.raw_usage or {})
    if one_hour is not None:
        payload[USAGE_KEY_CACHE_CREATION_1H] = min(
            one_hour, int(usage.cache_creation_input_tokens or 0)
        )
    # Only the upstream payload can tell "reported 0" from "not reported";
    # without it the flag stays absent (unknown). Ledger-only: the wire response
    # models list their usage fields explicitly and never echo this key.
    if usage.raw_usage is not None:
        reported = (
            cache_fields_reported(usage.raw_usage)
            or usage.cache_read_input_tokens > 0
            or usage.cache_creation_input_tokens > 0
        )
        payload[USAGE_KEY_CACHE_REPORTED] = 1 if reported else 0
    return payload


def _first_positive(source: dict[str, Any], keys: tuple[str, ...]) -> int:
    """按顺序取第一个正整数值；全部缺失 / 为零时返回 0。"""
    for key in keys:
        value = _safe_int(source.get(key))
        if value > 0:
            return value
    return 0


def _safe_int(value: Any) -> int:
    """容错整型转换：None / 非数值字符串 / 浮点 → ``int``，失败返回 0。"""
    if value is None:
        return 0
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0
