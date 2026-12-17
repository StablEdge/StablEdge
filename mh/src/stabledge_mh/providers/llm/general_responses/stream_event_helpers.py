"""Responses SSE → Messages 风格事件转换的共享 helper 工具。

从 ``stream_event_converter.py`` 拆出，专注无副作用的事件构造工具：
  * ``terminal_events`` —— ``response.completed`` / ``response.incomplete`` /
    ``response.failed`` 共用的终止事件生成
  * ``make_delta`` —— text / function_call_args / reasoning_summary / refusal 共用
    的增量事件构造（含 fallback block_index 解析）
  * ``full_payload_delta`` / ``message_item_text`` —— 上游跳过增量、只在 ``*.done``
    给完整内容时的补发
  * ``build_block_skeleton`` —— Responses output item → Anthropic content_block 骨架
  * ``resolve_block_index`` —— 按 ``output_index`` → ``item_id`` 顺序解析 block index

本模块只依赖 ``stream_conversion_state``、constants、``field_mapping``，不反向
import ``stream_event_converter`` 或具体 handler 模块，避免循环 import。
"""

from __future__ import annotations

from typing import Any, Callable

from stabledge_mh.domain.models.llm_result import LlmStreamEvent

from .constants import (
    ANTHROPIC_CONTENT_TEXT,
    ANTHROPIC_CONTENT_THINKING,
    ANTHROPIC_CONTENT_TOOL_USE,
    DELTA_TYPE_INPUT_JSON,
    DELTA_TYPE_TEXT,
    MSG_EVENT_CONTENT_BLOCK_DELTA,
    MSG_EVENT_MESSAGE_DELTA,
    MSG_EVENT_MESSAGE_STOP,
    OUTPUT_ITEM_TYPE_FUNCTION_CALL,
    OUTPUT_ITEM_TYPE_MESSAGE,
    OUTPUT_ITEM_TYPE_REASONING,
)
from .field_mapping import map_stop_reason
from .stream_conversion_state import StreamConversionState


def terminal_events(
    data: dict[str, Any],
    state: StreamConversionState,
    *,
    status_fallback: str,
) -> list[LlmStreamEvent]:
    """``response.completed`` / ``response.incomplete`` / ``response.failed`` 共用的终止序列。

    生成 ``message_delta`` + ``message_stop`` 两个事件；``stop_reason`` 通过
    ``map_stop_reason`` 计算并放在 delta 中，作为下游 metadata 的唯一真相源。
    """
    response = data.get("response") if isinstance(data, dict) else None
    if not isinstance(response, dict):
        response = {}
    status = str(response.get("status") or status_fallback)
    incomplete_details = response.get("incomplete_details")
    incomplete_reason = (
        str(incomplete_details.get("reason"))
        if isinstance(incomplete_details, dict) and incomplete_details.get("reason")
        else None
    )
    usage = response.get("usage") if isinstance(response.get("usage"), dict) else {}
    stop_reason = map_stop_reason(
        status=status,
        incomplete_reason=incomplete_reason,
        has_function_call=state.has_function_call,
    )
    return [
        LlmStreamEvent(
            event_type=MSG_EVENT_MESSAGE_DELTA,
            data={
                "type": MSG_EVENT_MESSAGE_DELTA,
                "delta": {
                    "stop_reason": stop_reason,
                    "stop_sequence": None,
                    "status": status,
                    "incomplete_reason": incomplete_reason,
                },
                "usage": usage,
            },
        ),
        LlmStreamEvent(
            event_type=MSG_EVENT_MESSAGE_STOP,
            data={"type": MSG_EVENT_MESSAGE_STOP},
        ),
    ]


def make_delta(
    data: dict[str, Any],
    state: StreamConversionState,
    delta_type: str,
    payload_builder: Callable[[str], dict[str, Any]],
) -> list[LlmStreamEvent]:
    """通用 delta 事件构造：text / function_call_args / reasoning_summary 共用。

    delta 事件保留 fallback 以兼容某些代理省略 output_index 的情况。
    """
    delta = data.get("delta")
    if not isinstance(delta, str) or not delta:
        return []
    index = resolve_block_index(data, state, allow_fallback=True)
    if index is None:
        return []
    state.blocks_with_delta.add(index)
    return [
        LlmStreamEvent(
            event_type=MSG_EVENT_CONTENT_BLOCK_DELTA,
            data={
                "type": MSG_EVENT_CONTENT_BLOCK_DELTA,
                "index": index,
                "delta": {"type": delta_type, **payload_builder(delta)},
            },
        )
    ]


_FULL_PAYLOAD_KEYS: dict[str, str] = {
    DELTA_TYPE_INPUT_JSON: "partial_json",
    DELTA_TYPE_TEXT: "text",
}


def full_payload_delta(
    index: int,
    state: StreamConversionState,
    delta_type: str,
    value: Any,
) -> list[LlmStreamEvent]:
    """Emit a whole payload as one delta for a block that never received deltas."""
    if not isinstance(value, str) or not value:
        return []
    state.blocks_with_delta.add(index)
    return [
        LlmStreamEvent(
            event_type=MSG_EVENT_CONTENT_BLOCK_DELTA,
            data={
                "type": MSG_EVENT_CONTENT_BLOCK_DELTA,
                "index": index,
                "delta": {"type": delta_type, _FULL_PAYLOAD_KEYS[delta_type]: value},
            },
        )
    ]


def message_item_text(item: dict[str, Any]) -> str:
    """Concatenate ``output_text`` parts of a completed Responses ``message`` item."""
    content = item.get("content")
    if not isinstance(content, list):
        return ""
    return "".join(
        str(part.get("text") or "")
        for part in content
        if isinstance(part, dict) and part.get("type") == "output_text"
    )


def build_block_skeleton(item_type: str, item: dict[str, Any]) -> dict[str, Any] | None:
    """根据 Responses item 类型构造 Anthropic content_block 骨架。"""
    if item_type == OUTPUT_ITEM_TYPE_MESSAGE:
        return {"type": ANTHROPIC_CONTENT_TEXT, "text": ""}
    if item_type == OUTPUT_ITEM_TYPE_FUNCTION_CALL:
        return {
            "type": ANTHROPIC_CONTENT_TOOL_USE,
            "id": str(item.get("call_id") or item.get("id") or ""),
            "name": str(item.get("name") or ""),
            "input": {},
        }
    if item_type == OUTPUT_ITEM_TYPE_REASONING:
        return {"type": ANTHROPIC_CONTENT_THINKING, "thinking": ""}
    return None


def resolve_block_index(
    data: dict[str, Any],
    state: StreamConversionState,
    *,
    allow_fallback: bool = True,
) -> int | None:
    """按 ``output_index`` → ``item.id`` → ``item_id`` 顺序解析 block index。

    ``allow_fallback=False`` 用于必须严格命中的场景（如 ``output_item.done``）；
    ``allow_fallback=True`` 用于增量事件，避免代理省略 ``output_index`` 时漏写。
    """
    output_index = data.get("output_index")
    if isinstance(output_index, int):
        idx = state.output_index_to_block_index.get(output_index)
        if idx is not None:
            return idx
    item = data.get("item") if isinstance(data, dict) else None
    if isinstance(item, dict):
        item_id = item.get("id") or item.get("call_id")
        if isinstance(item_id, str) and item_id in state.item_id_to_block_index:
            return state.item_id_to_block_index[item_id]
    item_id = data.get("item_id")
    if isinstance(item_id, str) and item_id in state.item_id_to_block_index:
        return state.item_id_to_block_index[item_id]
    if not allow_fallback or state.next_block_index == 0:
        return None
    return state.next_block_index - 1
