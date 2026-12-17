"""DeepSeek 流式事件 → ``LlmStreamResult`` usage / metadata 聚合。

从 ``llm_adapter.py`` 拆出，保持 adapter ≤ 350 行（``LLM工程化规范.md`` §3.2）。
本模块严格只做 in-place 累积，不抛异常、不做错误分类。

入口：
  * ``accumulate_raw_chunk`` —— 从 raw DeepSeek chunk 累积 ``response_id`` /
    ``system_fingerprint`` / ``usage`` / KV Cache + reasoning tokens metadata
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
from .field_mapping import (
    USAGE_KEY_COMPLETION_TOKENS_DETAILS,
    first_int_by_alias,
    safe_int,
)
from .metadata_keys import (
    STREAM_METADATA_DEEPSEEK_PROMPT_CACHE_HIT_TOKENS,
    STREAM_METADATA_DEEPSEEK_PROMPT_CACHE_MISS_TOKENS,
    STREAM_METADATA_DEEPSEEK_REASONING_TOKENS,
    STREAM_METADATA_RESPONSE_ID,
    STREAM_METADATA_STATUS,
    STREAM_METADATA_STOP_REASON,
    STREAM_METADATA_SYSTEM_FINGERPRINT,
    STREAM_STATUS_COMPLETED,
)
from .usage_aliases import (
    DEEPSEEK_USAGE_KEY_PROMPT_CACHE_HIT_TOKENS,
    DEEPSEEK_USAGE_KEY_PROMPT_CACHE_MISS_TOKENS,
    REASONING_TOKEN_ALIASES,
)


def accumulate_raw_chunk(
    raw_event: LlmStreamEvent,
    usage: LlmUsage,
    metadata: dict[str, Any],
    raw_usage_accumulator: dict[str, Any],
) -> None:
    """从原始 DeepSeek chunk 中累积 ``response_id`` / ``system_fingerprint`` /
    ``usage`` / KV Cache + reasoning tokens metadata。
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
        _enrich_deepseek_usage_metadata(usage_payload, metadata)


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


# ---------------------------------------------------------------------------
# 内部
# ---------------------------------------------------------------------------
def _enrich_deepseek_usage_metadata(
    usage_payload: dict[str, Any],
    metadata: dict[str, Any],
) -> None:
    """把 DeepSeek KV Cache / reasoning token usage 写入 stream metadata。

    metadata 字段命名见 ``metadata_keys.STREAM_METADATA_DEEPSEEK_*``。仅在
    上游显式提供这些 usage 字段时写入，避免造假。
    """
    hit_tokens = safe_int(usage_payload.get(DEEPSEEK_USAGE_KEY_PROMPT_CACHE_HIT_TOKENS), -1)
    if hit_tokens >= 0:
        metadata[STREAM_METADATA_DEEPSEEK_PROMPT_CACHE_HIT_TOKENS] = hit_tokens

    miss_tokens = safe_int(usage_payload.get(DEEPSEEK_USAGE_KEY_PROMPT_CACHE_MISS_TOKENS), -1)
    if miss_tokens >= 0:
        metadata[STREAM_METADATA_DEEPSEEK_PROMPT_CACHE_MISS_TOKENS] = miss_tokens

    reasoning_tokens = 0
    completion_details = usage_payload.get(USAGE_KEY_COMPLETION_TOKENS_DETAILS)
    if isinstance(completion_details, dict):
        reasoning_tokens = first_int_by_alias(completion_details, REASONING_TOKEN_ALIASES)
    if reasoning_tokens > 0:
        metadata[STREAM_METADATA_DEEPSEEK_REASONING_TOKENS] = reasoning_tokens
