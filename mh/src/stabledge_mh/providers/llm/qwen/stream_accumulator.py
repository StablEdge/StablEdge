"""Qwen 流式事件 → ``LlmStreamResult`` usage / metadata 聚合。

从 ``llm_adapter.py`` 拆出，保持 adapter ≤ 350 行（``LLM工程化规范.md`` §3.2）。
本模块严格只做 in-place 累积，不抛异常、不做错误分类。

提供两个累积入口：
  * ``accumulate_raw_chunk`` —— 从 raw Qwen chunk 累积 ``response_id`` /
    ``system_fingerprint`` / ``usage``
  * ``accumulate_converted_event`` —— 从 converter 输出的 ``message_delta`` /
    ``message_stop`` 累积 ``stop_reason`` / ``status``
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.models.llm_result import LlmStreamEvent, LlmUsage

from . import completions_to_messages_converter as response_converter
from .constants import (
    MSG_EVENT_MESSAGE_DELTA,
    MSG_EVENT_MESSAGE_STOP,
    RESPONSE_KEY_USAGE,
)
from .metadata_keys import (
    STREAM_METADATA_QWEN_REASONING_TOKENS,
    STREAM_METADATA_RESPONSE_ID,
    STREAM_METADATA_STATUS,
    STREAM_METADATA_STOP_REASON,
    STREAM_METADATA_SYSTEM_FINGERPRINT,
    STREAM_STATUS_COMPLETED,
)


def accumulate_raw_chunk(
    raw_event: LlmStreamEvent,
    usage: LlmUsage,
    metadata: dict[str, Any],
    raw_usage_accumulator: dict[str, Any],
) -> None:
    """从原始 Qwen chunk 中累积 ``response_id`` / ``system_fingerprint`` / ``usage``。

    本函数读取 ``stream_event_converter`` 之前的原始 chunk；usage 写入统一 ``LlmUsage``
    字段，避免与 converter 的 ``_normalize_usage`` 双重转换。stop_reason 不在此处推导
    （由 converter 通过 ``message_delta`` 提供，对应 ``accumulate_converted_event``）。

    Qwen 思考模型 usage 中的 ``completion_tokens_details.reasoning_tokens`` 在
    converter ``usage_to_llm_usage`` 内已映射到 ``usage.reasoning_tokens``；本函数
    额外把它暴露到 ``metadata.qwen_reasoning_tokens``，供上层做思考耗费审计。
    """
    data = raw_event.data
    if not isinstance(data, dict):
        return
    rid = data.get("id")
    if isinstance(rid, str) and rid and metadata.get(STREAM_METADATA_RESPONSE_ID) is None:
        metadata[STREAM_METADATA_RESPONSE_ID] = rid
    fingerprint = data.get("system_fingerprint")
    if isinstance(fingerprint, str) and fingerprint:
        metadata[STREAM_METADATA_SYSTEM_FINGERPRINT] = fingerprint
    usage_payload = data.get(RESPONSE_KEY_USAGE)
    if isinstance(usage_payload, dict):
        merged = response_converter.usage_to_llm_usage(usage_payload)
        usage.input_tokens = merged.input_tokens
        usage.output_tokens = merged.output_tokens
        usage.cache_read_input_tokens = merged.cache_read_input_tokens
        usage.reasoning_tokens = merged.reasoning_tokens
        raw_usage_accumulator.update(usage_payload)
        if merged.reasoning_tokens:
            metadata[STREAM_METADATA_QWEN_REASONING_TOKENS] = merged.reasoning_tokens


def accumulate_converted_event(
    event: LlmStreamEvent,
    metadata: dict[str, Any],
) -> None:
    """从 converter 输出的事件累积 ``stop_reason`` 与终止 ``status``。

    converter 是 stop_reason 的唯一真相源：从 ``message_delta.delta.stop_reason``
    读取，避免与 adapter 端再次推导造成不一致。``message_stop`` 标记终止。
    """
    if event.event_type == MSG_EVENT_MESSAGE_DELTA:
        delta_payload = event.data.get("delta") or {}
        if isinstance(delta_payload, dict):
            stop_reason = delta_payload.get("stop_reason")
            if stop_reason is not None:
                metadata[STREAM_METADATA_STOP_REASON] = stop_reason
    elif event.event_type == MSG_EVENT_MESSAGE_STOP:
        metadata[STREAM_METADATA_STATUS] = STREAM_STATUS_COMPLETED
