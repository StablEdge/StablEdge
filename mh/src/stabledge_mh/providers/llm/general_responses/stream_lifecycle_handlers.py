"""Responses 生命周期事件（``response.*`` / ``output_item.*``）→ Messages 风格事件。

从 ``stream_event_converter.py`` 拆出：
  * ``on_response_created`` → ``message_start``
  * ``on_output_item_added`` → ``content_block_start``（不可识别 item 安静忽略，
    不消耗 block_index，避免后续真实 block 索引跳号）
  * ``on_output_item_done`` → ``content_block_stop``（严格匹配，未知 item 不 fallback；
    该 block 从未收到增量时先补发完整参数 / 文本）
  * ``on_function_call_arguments_done`` → 未收到参数增量时补发完整 ``input_json_delta``
  * ``on_response_completed`` / ``on_response_incomplete`` / ``on_response_failed``
    → ``message_delta`` + ``message_stop``（``response.failed`` 同时产生 ``error`` 事件）
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.models.llm_result import LlmStreamEvent

from .constants import (
    DELTA_TYPE_INPUT_JSON,
    DELTA_TYPE_TEXT,
    MSG_EVENT_CONTENT_BLOCK_START,
    MSG_EVENT_CONTENT_BLOCK_STOP,
    MSG_EVENT_ERROR,
    MSG_EVENT_MESSAGE_START,
    OUTPUT_ITEM_TYPE_FUNCTION_CALL,
    OUTPUT_ITEM_TYPE_MESSAGE,
    RESPONSE_STATUS_INCOMPLETE,
)
from .stream_conversion_state import StreamConversionState
from .stream_event_helpers import (
    build_block_skeleton,
    full_payload_delta,
    message_item_text,
    resolve_block_index,
    terminal_events,
)


def on_response_created(data: dict[str, Any], state: StreamConversionState) -> list[LlmStreamEvent]:
    state.started = True
    response = data.get("response") if isinstance(data, dict) else None
    if not isinstance(response, dict):
        response = {}
    return [
        LlmStreamEvent(
            event_type=MSG_EVENT_MESSAGE_START,
            data={
                "type": MSG_EVENT_MESSAGE_START,
                "message": {
                    "id": response.get("id"),
                    "type": "message",
                    "role": "assistant",
                    "model": response.get("model"),
                    "content": [],
                    "usage": response.get("usage") or {},
                },
            },
        )
    ]


def on_output_item_added(
    data: dict[str, Any], state: StreamConversionState
) -> list[LlmStreamEvent]:
    item = data.get("item")
    if not isinstance(item, dict):
        return []
    item_type = str(item.get("type") or "")

    # 先尝试构造 block 骨架；不支持的 item 类型（如 file_search_call）安全忽略
    # 且不消耗 block_index，避免后续真实 block 索引跳号。
    content_block = build_block_skeleton(item_type, item)
    if content_block is None:
        return []

    block_index = state.next_block_index
    state.next_block_index += 1

    output_index = data.get("output_index")
    if isinstance(output_index, int):
        state.output_index_to_block_index[output_index] = block_index
    item_id = item.get("id") or item.get("call_id")
    if isinstance(item_id, str) and item_id:
        state.item_id_to_block_index[item_id] = block_index

    if item_type == OUTPUT_ITEM_TYPE_FUNCTION_CALL:
        state.has_function_call = True

    return [
        LlmStreamEvent(
            event_type=MSG_EVENT_CONTENT_BLOCK_START,
            data={
                "type": MSG_EVENT_CONTENT_BLOCK_START,
                "index": block_index,
                "content_block": content_block,
            },
        )
    ]


def on_output_item_done(data: dict[str, Any], state: StreamConversionState) -> list[LlmStreamEvent]:
    # 严格匹配：未知 item 的 done 不应通过 fallback 误关上一个真实 block。
    index = resolve_block_index(data, state, allow_fallback=False)
    if index is None:
        return []
    events: list[LlmStreamEvent] = []
    item = data.get("item")
    if isinstance(item, dict) and index not in state.blocks_with_delta:
        item_type = str(item.get("type") or "")
        if item_type == OUTPUT_ITEM_TYPE_FUNCTION_CALL:
            events.extend(
                full_payload_delta(index, state, DELTA_TYPE_INPUT_JSON, item.get("arguments"))
            )
        elif item_type == OUTPUT_ITEM_TYPE_MESSAGE:
            events.extend(
                full_payload_delta(index, state, DELTA_TYPE_TEXT, message_item_text(item))
            )
    events.append(
        LlmStreamEvent(
            event_type=MSG_EVENT_CONTENT_BLOCK_STOP,
            data={"type": MSG_EVENT_CONTENT_BLOCK_STOP, "index": index},
        )
    )
    return events


def on_function_call_arguments_done(
    data: dict[str, Any], state: StreamConversionState
) -> list[LlmStreamEvent]:
    """Emit the full arguments when the upstream skipped every argument delta."""
    index = resolve_block_index(data, state, allow_fallback=False)
    if index is None or index in state.blocks_with_delta:
        return []
    return full_payload_delta(index, state, DELTA_TYPE_INPUT_JSON, data.get("arguments"))


def on_response_completed(
    data: dict[str, Any], state: StreamConversionState
) -> list[LlmStreamEvent]:
    return terminal_events(data, state, status_fallback="completed")


def on_response_incomplete(
    data: dict[str, Any], state: StreamConversionState
) -> list[LlmStreamEvent]:
    return terminal_events(data, state, status_fallback=RESPONSE_STATUS_INCOMPLETE)


def on_response_failed(data: dict[str, Any], state: StreamConversionState) -> list[LlmStreamEvent]:
    response = data.get("response") if isinstance(data, dict) else None
    error_obj: dict[str, Any] = {}
    if isinstance(response, dict):
        err = response.get("error")
        if isinstance(err, dict):
            error_obj = err
    return [
        LlmStreamEvent(
            event_type=MSG_EVENT_ERROR,
            data={"type": MSG_EVENT_ERROR, "error": error_obj or {"type": "response_failed"}},
        )
    ]
