"""general-responses 流式事件 → ``LlmStreamResult`` usage / metadata 聚合。

从 ``llm_adapter.py`` 拆出，保持 adapter ≤ 350 行（``LLM工程化规范.md`` §3.2）。
本模块严格只做 in-place 累积，不抛异常、不做错误分类。

与 ``general_messages.stream_accumulator`` 的协议差异：
  * messages 处理 Anthropic 原生事件（单层流）
  * responses 处理 raw ``response.*`` 事件 → converter 转换后的 ``message_*`` 事件
    （两层流）
  * 因此提供两个累积入口：
    - ``accumulate_raw_event`` —— 从 raw ``response.created`` / ``response.completed``
      / ``response.incomplete`` / ``response.failed`` 累积 ``response_id`` /
      ``status`` / ``usage`` / ``incomplete_reason``
    - ``accumulate_converted_event`` —— 从 converter 输出的 ``message_delta``
      累积 ``stop_reason`` / ``incomplete_reason``（converter 是 stop_reason 的
      唯一真相源，避免与 raw event 推导双源不一致）
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.models.llm_result import LlmStreamEvent, LlmUsage

from . import responses_to_messages_converter as response_converter
from .constants import (
    MSG_EVENT_MESSAGE_DELTA,
    SSE_EVENT_RESPONSE_COMPLETED,
    SSE_EVENT_RESPONSE_CREATED,
    SSE_EVENT_RESPONSE_FAILED,
    SSE_EVENT_RESPONSE_INCOMPLETE,
)
from .metadata_keys import (
    STREAM_METADATA_INCOMPLETE_REASON,
    STREAM_METADATA_RESPONSE_ID,
    STREAM_METADATA_STATUS,
    STREAM_METADATA_STOP_REASON,
)


def accumulate_raw_event(
    raw_event: LlmStreamEvent,
    usage: LlmUsage,
    metadata: dict[str, Any],
    raw_usage_accumulator: dict[str, Any],
) -> None:
    """从 raw Responses 事件中累积 ``response_id`` / ``status`` / ``usage``。

    本函数读取 ``stream_event_converter`` 之前的原始事件；usage 写入统一 ``LlmUsage``
    字段，避免与 converter 的 ``_normalize_usage`` 双重转换。stop_reason 不在此处
    推导（converter 通过 ``message_delta`` 提供，对应 ``accumulate_converted_event``）。
    """
    if raw_event.event_type == SSE_EVENT_RESPONSE_CREATED:
        response = raw_event.data.get("response")
        if isinstance(response, dict):
            if response.get("id") is not None:
                metadata[STREAM_METADATA_RESPONSE_ID] = str(response["id"])
            if response.get("status") is not None:
                metadata[STREAM_METADATA_STATUS] = str(response["status"])
        return
    if raw_event.event_type in (
        SSE_EVENT_RESPONSE_COMPLETED,
        SSE_EVENT_RESPONSE_INCOMPLETE,
        SSE_EVENT_RESPONSE_FAILED,
    ):
        response = raw_event.data.get("response")
        if not isinstance(response, dict):
            return
        if response.get("id") is not None:
            metadata[STREAM_METADATA_RESPONSE_ID] = str(response["id"])
        status = response.get("status")
        if status is not None:
            metadata[STREAM_METADATA_STATUS] = str(status)
        incomplete_details = response.get("incomplete_details")
        if isinstance(incomplete_details, dict) and incomplete_details.get("reason"):
            metadata[STREAM_METADATA_INCOMPLETE_REASON] = str(incomplete_details["reason"])
        usage_payload = response.get("usage")
        if isinstance(usage_payload, dict):
            merged = response_converter.usage_to_llm_usage(usage_payload)
            usage.input_tokens = merged.input_tokens
            usage.output_tokens = merged.output_tokens
            usage.cache_creation_input_tokens = merged.cache_creation_input_tokens
            usage.cache_read_input_tokens = merged.cache_read_input_tokens
            usage.reasoning_tokens = merged.reasoning_tokens
            raw_usage_accumulator.update(usage_payload)


def accumulate_converted_event(
    event: LlmStreamEvent,
    metadata: dict[str, Any],
) -> None:
    """从 converter 输出的 ``message_delta`` 累积 ``stop_reason`` / ``incomplete_reason``。

    converter 是 stop_reason 的唯一真相源：从 ``message_delta.delta.stop_reason``
    与 ``incomplete_reason`` 读取，避免与 adapter 端再次推导造成不一致（P1）。
    """
    if event.event_type != MSG_EVENT_MESSAGE_DELTA:
        return
    delta_payload = event.data.get("delta") or {}
    if not isinstance(delta_payload, dict):
        return
    stop_reason = delta_payload.get("stop_reason")
    if stop_reason is not None:
        metadata[STREAM_METADATA_STOP_REASON] = stop_reason
    incomplete_reason = delta_payload.get("incomplete_reason")
    if incomplete_reason is not None:
        metadata[STREAM_METADATA_INCOMPLETE_REASON] = incomplete_reason
