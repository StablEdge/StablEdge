"""Responses SSE event → Messages 风格 ``LlmStreamEvent`` 的调度入口。

只做事件级转换。输出生命周期::

    message_start → (content_block_start → content_block_delta* →
    content_block_stop)* → message_delta → message_stop

模块拆分（PR2 后）：
  * 状态对象：:mod:`stream_conversion_state`
  * 生命周期事件（``response.*`` / ``output_item.*``）：:mod:`stream_lifecycle_handlers`
  * 增量 / refusal / error 事件：:mod:`stream_delta_handlers`
  * 共享 helper（terminal / delta / skeleton / block_index）：:mod:`stream_event_helpers`

为兼容现有测试 / 客户端 ``from .stream_event_converter import StreamConversionState``，
本模块继续 re-export ``StreamConversionState``。
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.models.llm_result import LlmStreamEvent

from .constants import (
    SSE_EVENT_ERROR,
    SSE_EVENT_FUNCTION_CALL_ARG_DELTA,
    SSE_EVENT_FUNCTION_CALL_ARG_DONE,
    SSE_EVENT_OUTPUT_ITEM_ADDED,
    SSE_EVENT_OUTPUT_ITEM_DONE,
    SSE_EVENT_OUTPUT_TEXT_DELTA,
    SSE_EVENT_REASONING_SUMMARY_DELTA,
    SSE_EVENT_REFUSAL_DELTA,
    SSE_EVENT_RESPONSE_COMPLETED,
    SSE_EVENT_RESPONSE_CREATED,
    SSE_EVENT_RESPONSE_FAILED,
    SSE_EVENT_RESPONSE_INCOMPLETE,
    SSE_INTERNAL_DONE_KEY,
)
from .stream_conversion_state import StreamConversionState  # noqa: F401 — 兼容旧 import
from .stream_delta_handlers import (
    on_error_event,
    on_function_call_delta,
    on_reasoning_summary_delta,
    on_refusal_delta,
    on_text_delta,
)
from .stream_lifecycle_handlers import (
    on_function_call_arguments_done,
    on_output_item_added,
    on_output_item_done,
    on_response_completed,
    on_response_created,
    on_response_failed,
    on_response_incomplete,
)


def handle(
    event_type: str,
    data: dict[str, Any],
    state: StreamConversionState,
) -> list[LlmStreamEvent]:
    """根据 Responses SSE 事件类型，输出 0..N 个 Messages 风格事件。"""
    if data.get(SSE_INTERNAL_DONE_KEY) is True:
        return []

    handler = _HANDLER_TABLE.get(event_type)
    if handler is None:
        return []
    return handler(data, state)


# 事件名 → handler 注册表。新增事件类型时在这里登记，handler 实现放对应模块。
_HANDLER_TABLE: dict[str, Any] = {
    SSE_EVENT_RESPONSE_CREATED: on_response_created,
    SSE_EVENT_OUTPUT_ITEM_ADDED: on_output_item_added,
    SSE_EVENT_OUTPUT_ITEM_DONE: on_output_item_done,
    SSE_EVENT_OUTPUT_TEXT_DELTA: on_text_delta,
    SSE_EVENT_FUNCTION_CALL_ARG_DELTA: on_function_call_delta,
    SSE_EVENT_FUNCTION_CALL_ARG_DONE: on_function_call_arguments_done,
    SSE_EVENT_REASONING_SUMMARY_DELTA: on_reasoning_summary_delta,
    SSE_EVENT_REFUSAL_DELTA: on_refusal_delta,
    SSE_EVENT_RESPONSE_COMPLETED: on_response_completed,
    SSE_EVENT_RESPONSE_INCOMPLETE: on_response_incomplete,
    SSE_EVENT_RESPONSE_FAILED: on_response_failed,
    SSE_EVENT_ERROR: on_error_event,
}
