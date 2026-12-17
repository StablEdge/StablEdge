"""Moonshot 流式事件 → ``LlmStreamResult`` usage / metadata 聚合。

从 ``llm_adapter.py`` 拆出，保持 adapter ≤ 350 行（``LLM工程化规范.md`` §3.2）。
本模块严格只做 in-place 累积，不抛异常、不做错误分类。

与 ``general_completions.stream_accumulator`` 同形，仅 import 路径不同。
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
    """从原始 Moonshot chunk 中累积 ``response_id`` / ``system_fingerprint`` / ``usage``。"""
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


def accumulate_converted_event(
    event: LlmStreamEvent,
    metadata: dict[str, Any],
) -> None:
    """从 converter 输出的事件累积 ``stop_reason`` 与终止 ``status``。"""
    if event.event_type == MSG_EVENT_MESSAGE_DELTA:
        delta_payload = event.data.get("delta") or {}
        if isinstance(delta_payload, dict):
            stop_reason = delta_payload.get("stop_reason")
            if stop_reason is not None:
                metadata[STREAM_METADATA_STOP_REASON] = stop_reason
    elif event.event_type == MSG_EVENT_MESSAGE_STOP:
        metadata[STREAM_METADATA_STATUS] = STREAM_STATUS_COMPLETED
