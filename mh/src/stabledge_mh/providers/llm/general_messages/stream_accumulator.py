"""general-messages 流式事件 → ``LlmStreamResult`` usage / metadata 聚合。

从 ``llm_adapter.py`` 拆出，保持 adapter ≤ 350 行（``LLM工程化规范.md`` §3.2）。
本模块严格只做 in-place 累积，不抛异常、不做错误分类。

文档对照：
  * 事件生命周期与字段：Anthropic《Streaming Messages》文档
  * ``message_start.message`` 已知字段（无 ``request_id``，``request_id`` 仅在
    错误 body 与 HTTP ``request-id`` header 中出现）。
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.models.llm_result import LlmStreamEvent, LlmStreamResult, LlmUsage

from . import llm_stream_parser as stream_parser
from .constants import (
    RESPONSE_KEY_CONTAINER,
    RESPONSE_KEY_ID,
    RESPONSE_KEY_MODEL,
    RESPONSE_KEY_STOP_DETAILS,
    RESPONSE_KEY_STOP_REASON,
    RESPONSE_KEY_STOP_SEQUENCE,
    RESPONSE_KEY_USAGE,
    STREAM_EVENT_MESSAGE_DELTA,
    STREAM_EVENT_MESSAGE_START,
    STREAM_EVENT_MESSAGE_STOP,
)
from .metadata_keys import (
    STREAM_METADATA_CONTAINER,
    STREAM_METADATA_MESSAGE_ID,
    STREAM_METADATA_STATUS,
    STREAM_METADATA_STOP_DETAILS,
    STREAM_METADATA_STOP_REASON,
    STREAM_METADATA_STOP_SEQUENCE,
    STREAM_STATUS_COMPLETED,
)

# 内部 result_ref 字典的固定 key，避免在多处复用裸字符串。
RESULT_REF_KEY = "stream"


def accumulate_event(
    event: LlmStreamEvent,
    usage: LlmUsage,
    metadata: dict[str, Any],
    raw_usage_accumulator: dict[str, Any],
    result_ref: dict[str, LlmStreamResult],
) -> None:
    """根据事件类型累积 usage 与 metadata（in-place）。

    ``result_ref[RESULT_REF_KEY]`` 是回填 ``LlmStreamResult.model`` 的句柄：
    上游 ``message_start.message.model`` 才是实际推理模型名，需要覆盖
    ``RelayContext.provider_model`` 占位值。
    """
    if event.event_type == STREAM_EVENT_MESSAGE_START:
        _accumulate_message_start(event, usage, metadata, raw_usage_accumulator, result_ref)
    elif event.event_type == STREAM_EVENT_MESSAGE_DELTA:
        _accumulate_message_delta(event, usage, metadata, raw_usage_accumulator)
    elif event.event_type == STREAM_EVENT_MESSAGE_STOP:
        metadata[STREAM_METADATA_STATUS] = STREAM_STATUS_COMPLETED


def _accumulate_message_start(
    event: LlmStreamEvent,
    usage: LlmUsage,
    metadata: dict[str, Any],
    raw_usage_accumulator: dict[str, Any],
    result_ref: dict[str, LlmStreamResult],
) -> None:
    message = event.data.get("message")
    if not isinstance(message, dict):
        return
    if message.get(RESPONSE_KEY_ID) is not None:
        metadata[STREAM_METADATA_MESSAGE_ID] = str(message.get(RESPONSE_KEY_ID))
    inner_model = message.get(RESPONSE_KEY_MODEL)
    if isinstance(inner_model, str) and inner_model:
        stream_result = result_ref.get(RESULT_REF_KEY)
        if stream_result is not None:
            stream_result.model = inner_model
    container = message.get(RESPONSE_KEY_CONTAINER)
    if isinstance(container, dict):
        metadata[STREAM_METADATA_CONTAINER] = container
    # 注：``message_start.message`` 不含 ``request_id``（Anthropic《Streaming Messages》文档样本）；
    # ``request_id`` 仅在错误 body 与 HTTP ``request-id`` header 中出现，
    # 流式路径已在打开连接后从 header 写入 metadata。
    stream_parser.merge_usage_into(usage, message.get(RESPONSE_KEY_USAGE), raw_usage_accumulator)


def _accumulate_message_delta(
    event: LlmStreamEvent,
    usage: LlmUsage,
    metadata: dict[str, Any],
    raw_usage_accumulator: dict[str, Any],
) -> None:
    delta = event.data.get("delta")
    if isinstance(delta, dict):
        stop_reason = delta.get(RESPONSE_KEY_STOP_REASON)
        if stop_reason is not None:
            metadata[STREAM_METADATA_STOP_REASON] = str(stop_reason)
            metadata[STREAM_METADATA_STATUS] = STREAM_STATUS_COMPLETED
        stop_sequence = delta.get(RESPONSE_KEY_STOP_SEQUENCE)
        if stop_sequence is not None:
            metadata[STREAM_METADATA_STOP_SEQUENCE] = str(stop_sequence)
        stop_details = delta.get(RESPONSE_KEY_STOP_DETAILS)
        if isinstance(stop_details, dict):
            metadata[STREAM_METADATA_STOP_DETAILS] = stop_details
    stream_parser.merge_usage_into(usage, event.data.get(RESPONSE_KEY_USAGE), raw_usage_accumulator)
