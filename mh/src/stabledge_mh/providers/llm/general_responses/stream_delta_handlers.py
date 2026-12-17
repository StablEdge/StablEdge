"""Responses 增量 / refusal / error 事件 → Messages 风格事件。

从 ``stream_event_converter.py`` 拆出。所有 handler 共用 ``make_delta`` helper，
保证 text / function_call_args / reasoning_summary / refusal 走同一条 fallback
block_index 解析路径，避免不同代理在 ``output_index`` 缺失时行为不一致。
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.models.llm_result import LlmStreamEvent

from .constants import (
    DELTA_TYPE_INPUT_JSON,
    DELTA_TYPE_TEXT,
    DELTA_TYPE_THINKING,
    MSG_EVENT_ERROR,
)
from .stream_conversion_state import StreamConversionState
from .stream_event_helpers import make_delta


def on_text_delta(data: dict[str, Any], state: StreamConversionState) -> list[LlmStreamEvent]:
    return make_delta(data, state, DELTA_TYPE_TEXT, lambda d: {"text": d})


def on_function_call_delta(
    data: dict[str, Any], state: StreamConversionState
) -> list[LlmStreamEvent]:
    return make_delta(data, state, DELTA_TYPE_INPUT_JSON, lambda d: {"partial_json": d})


def on_reasoning_summary_delta(
    data: dict[str, Any], state: StreamConversionState
) -> list[LlmStreamEvent]:
    return make_delta(data, state, DELTA_TYPE_THINKING, lambda d: {"thinking": d})


def on_refusal_delta(data: dict[str, Any], state: StreamConversionState) -> list[LlmStreamEvent]:
    """安全拒答增量：作为 ``text_delta`` 透传，避免拒答内容静默丢失。"""
    return make_delta(data, state, DELTA_TYPE_TEXT, lambda d: {"text": d})


def on_error_event(data: dict[str, Any], state: StreamConversionState) -> list[LlmStreamEvent]:
    error_obj = data.get("error")
    if not isinstance(error_obj, dict):
        error_obj = {"type": "stream_error", "message": str(data)[:200]}
    return [
        LlmStreamEvent(
            event_type=MSG_EVENT_ERROR,
            data={"type": MSG_EVENT_ERROR, "error": error_obj},
        )
    ]
