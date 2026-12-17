"""写到输出上限照常收尾（P-040c）的传输层：请求字段开关、结束原因的读取与挂载、done 边界的截断判定。

- 主对话的续写包装用 ``max_tokens_stop(...)`` 包住每一次模型调用，``request`` 据 ``current_max_tokens_stop``
  给请求体带上 ``max_tokens_stop``；起标题、压缩摘要等辅助请求拿到缺省 None，不带字段（仍是错误口径）。
- 流式 done / 非流式响应里的结束原因统一挂到 ``response_metadata.stop_reason``，续写层只看这一个键。
"""

from __future__ import annotations

import contextvars
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Any

from app.primitives.messages import AIMessageChunk
from app.primitives.outputs import ChatGenerationChunk

from .constants import (
    GENERATE_FINISH_REASON_FIELD,
    RESPONSE_META_STOP_REASON,
    STOP_REASON_MAX_TOKENS,
    TRUNCATION_STOP_REASONS,
)
from .errors import error_from_event
from .tool_call_guard import IncompleteToolCallError

#: 工具参数写到一半撞上输出上限（done 带 `stop_reason=max_tokens`）时改抛的结构化截断错误：
#: 和老口径下 DAB / 本地核心发的错误帧同一码、同一不可重试，直接进分块纠偏（P-040c ②），
#: 不先被当成 `incomplete_tool_call` 原样重发。
MAX_TOKENS_TRUNCATED_EVENT: dict[str, Any] = {
    "type": "error",
    "code": "max_tokens_truncated",
    "message": (
        "max_tokens_truncated: model output hit the provider max_tokens limit "
        "(stop_reason=max_tokens) while tool call arguments were still incomplete"
    ),
    "retryable": False,
}

current_max_tokens_stop: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "current_max_tokens_stop",
    default=None,
)


@contextmanager
def max_tokens_stop(value: str) -> Iterator[None]:
    """在这段调用里给发出的请求带上 ``max_tokens_stop=value``。"""
    token = current_max_tokens_stop.set(value)
    try:
        yield
    finally:
        current_max_tokens_stop.reset(token)


def normalize_stop_reason(value: Any) -> str | None:
    """结束原因归一：截断的各种同义写法（不分大小写）→ ``max_tokens``，其余原样；空值为 None。"""
    if not value:
        return None
    text = str(value)
    return STOP_REASON_MAX_TOKENS if text.lower() in TRUNCATION_STOP_REASONS else text


def stop_reason_of(message: Any) -> str | None:
    """一次回复的结束原因（`response_metadata.stop_reason`）；没有时为 None。"""
    meta = getattr(message, "response_metadata", None)
    value = meta.get(RESPONSE_META_STOP_REASON) if isinstance(meta, dict) else None
    return str(value) if value else None


def stop_meta(data: dict[str, Any]) -> dict[str, str]:
    """非流式响应的结束原因（OpenAI 形状 `choices[0].finish_reason` 优先，其次顶层 `stop_reason`）→ response_metadata。"""
    choices = data.get("choices") or []
    first = choices[0] if choices and isinstance(choices[0], dict) else {}
    value = normalize_stop_reason(first.get(GENERATE_FINISH_REASON_FIELD) or data.get(RESPONSE_META_STOP_REASON))
    return {RESPONSE_META_STOP_REASON: value} if value else {}


def done_boundary_chunks(
    args_report: Callable[[], Iterator[tuple[Any, str | None]]],
    event: dict[str, Any],
) -> Iterator[tuple[Any, str | None]]:
    """done 边界：先跑参数校验 *args_report*，再挂结束原因 chunk。

    `stop_reason=max_tokens` 且参数不完整时改抛 `max_tokens_truncated`。改抛的错误在 except 外抛，异常链上没有
    `IncompleteToolCallError`，和老口径的截断错误帧完全一样：分块纠偏不按「参数太短」跳过。
    """
    stop_reason = normalize_stop_reason(event.get(RESPONSE_META_STOP_REASON))
    try:
        chunks = list(args_report())
    except IncompleteToolCallError:
        if stop_reason != STOP_REASON_MAX_TOKENS:
            raise
        cut_by_limit = True
    else:
        cut_by_limit = False
    if cut_by_limit:
        raise error_from_event(MAX_TOKENS_TRUNCATED_EVENT)
    yield from chunks
    if stop_reason:
        meta = {RESPONSE_META_STOP_REASON: stop_reason}
        yield (ChatGenerationChunk(message=AIMessageChunk(content="", response_metadata=meta)), None)
