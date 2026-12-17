"""Anthropic Messages SSE → ``LlmStreamEvent`` 序列。

Anthropic 流式事件生命周期::

    message_start
      → (content_block_start → content_block_delta* → content_block_stop)*
      → message_delta
      → message_stop

SSE 协议规范要点（对齐生产 ``app/providers/llm/anthropic/client_factory.py``）：

  * ``event:`` 行携带事件名
  * ``data:`` 行可能出现多次，需要拼接
  * **空行**（``\\n``）是事件分隔符，触发当前累积 data 的 flush
  * ``:`` 开头的行是 SSE 注释，应忽略
  * ``data: [DONE]`` 是终止哨兵
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any, Iterable

from stabledge_mh.domain.models.llm_result import LlmStreamEvent, LlmUsage

from .constants import (
    SSE_DONE_SENTINEL,
    SSE_FIELD_COMMENT,
    SSE_FIELD_DATA,
    SSE_FIELD_EVENT,
    SSE_INTERNAL_DONE_EVENT,
    SSE_INTERNAL_DONE_FLAG,
    SSE_INTERNAL_INVALID_JSON_FLAG,
    SSE_INTERNAL_NON_DICT_FLAG,
    SSE_INTERNAL_RAW_KEY,
    SSE_INTERNAL_RAW_TRUNCATE_BYTES,
    STREAM_EVENT_MESSAGE_DELTA,
    STREAM_EVENT_MESSAGE_START,
    USAGE_KEY_CACHE_CREATION_INPUT_TOKENS,
    USAGE_KEY_CACHE_READ_INPUT_TOKENS,
    USAGE_KEY_INPUT_TOKENS,
    USAGE_KEY_OUTPUT_TOKENS,
)
from .usage_aliases import REASONING_TOKEN_ALIASES

DEFAULT_UNKNOWN_EVENT = "unknown"


async def parse_stream(
    raw_lines: AsyncIterator[str],
) -> AsyncIterator[LlmStreamEvent]:
    """将原始 SSE 行流解析为 ``LlmStreamEvent`` 迭代器。

    ``raw_lines`` 通常来自 ``httpx.Response.aiter_lines()``，每个元素是去掉换行符
    的一行字符串（空字符串代表事件分隔符）。
    """
    current_event: str | None = None
    data_buffer: list[str] = []
    done_reached = False

    async for raw_line in raw_lines:
        line = raw_line.rstrip("\r\n")

        if line == "":
            event = _flush_event(current_event, data_buffer)
            if event is not None:
                yield event
                if event.data.get(SSE_INTERNAL_DONE_FLAG) is True:
                    done_reached = True
                    break
            current_event = None
            data_buffer = []
            continue

        if line.startswith(SSE_FIELD_COMMENT) and not line.startswith(SSE_FIELD_DATA):
            # SSE 注释行（包含 keep-alive ping），忽略。
            # 注意：``data:`` 在某些库实现中可能被截断为 ``:data...``，但 Anthropic
            # 不使用这种形式，这里只识别标准 RFC 8895 注释。
            continue

        if line.startswith(SSE_FIELD_EVENT):
            current_event = line[len(SSE_FIELD_EVENT) :].strip()
            continue

        if line.startswith(SSE_FIELD_DATA):
            data_buffer.append(line[len(SSE_FIELD_DATA) :].lstrip())
            continue

    if not done_reached:
        event = _flush_event(current_event, data_buffer)
        if event is not None:
            yield event


def _flush_event(event_name: str | None, data_lines: list[str]) -> LlmStreamEvent | None:
    """将累积的 SSE 片段聚合为一个 ``LlmStreamEvent``；无 data 时返回 ``None``。"""
    if not data_lines:
        return None

    data_str = "\n".join(data_lines).strip()
    if not data_str:
        return None

    if data_str == SSE_DONE_SENTINEL:
        # 用内部哨兵字段标记终止，调用方读到该事件后应停止迭代。
        return LlmStreamEvent(
            event_type=SSE_INTERNAL_DONE_EVENT,
            data={SSE_INTERNAL_DONE_FLAG: True},
        )

    try:
        parsed = json.loads(data_str)
    except json.JSONDecodeError:
        # 上游偶发畸形 JSON 时，用 raw 字符串占位，便于上层日志诊断。
        return LlmStreamEvent(
            event_type=event_name or DEFAULT_UNKNOWN_EVENT,
            data={
                SSE_INTERNAL_INVALID_JSON_FLAG: True,
                SSE_INTERNAL_RAW_KEY: data_str[:SSE_INTERNAL_RAW_TRUNCATE_BYTES],
            },
        )

    if not isinstance(parsed, dict):
        return LlmStreamEvent(
            event_type=event_name or DEFAULT_UNKNOWN_EVENT,
            data={SSE_INTERNAL_NON_DICT_FLAG: True, SSE_INTERNAL_RAW_KEY: parsed},
        )

    # 若 ``event:`` 名缺失，则尝试从 JSON ``type`` 推断
    resolved_event = event_name or str(parsed.get("type") or DEFAULT_UNKNOWN_EVENT)
    return LlmStreamEvent(event_type=resolved_event, data=parsed)


def extract_usage_from_stream_events(
    events: Iterable[LlmStreamEvent],
) -> LlmUsage:
    """从已收集的流式事件中提取最终 usage。

    Anthropic 在两个事件上分别返回 usage：
      * ``message_start.message.usage`` —— 初始（input_tokens、cache_*）
      * ``message_delta.usage``         —— 增量（output_tokens 累计）

    本函数按事件出现顺序合并，``message_delta`` 中存在的字段会覆盖
    ``message_start`` 同名字段。
    """
    usage = LlmUsage(raw_usage={})
    last_raw: dict[str, Any] = {}

    for event in events:
        if event.event_type == STREAM_EVENT_MESSAGE_START:
            message = event.data.get("message")
            if isinstance(message, dict):
                merge_usage_into(usage, message.get("usage"), last_raw)
        elif event.event_type == STREAM_EVENT_MESSAGE_DELTA:
            merge_usage_into(usage, event.data.get("usage"), last_raw)

    usage.raw_usage = last_raw or None
    return usage


def merge_usage_into(
    usage: LlmUsage,
    payload: Any,
    raw_accumulator: dict[str, Any],
) -> None:
    """合并单个 usage payload 到累积态（公开 helper：流式 / 非流式 / adapter 三处共用）。

    必须与非流式 ``llm_response_parser._parse_usage`` 字段集保持一致：
      * input/output tokens
      * cache creation / read tokens
      * reasoning tokens（兼容三种别名，源自 ``usage_aliases.REASONING_TOKEN_ALIASES``）

    Anthropic 官方 ``message_delta.usage`` 是 **累积值**（Anthropic《Streaming Messages》文档
    §Event types Warning），因此本函数对每个字段执行 **覆盖**（``=``），不做加法，
    避免重复计数。

    其它 Anthropic 专属嵌套结构通过 ``raw_accumulator``（最终落到 ``raw_usage``）保留。
    """
    if not isinstance(payload, dict):
        return
    raw_accumulator.update(payload)
    if USAGE_KEY_INPUT_TOKENS in payload:
        usage.input_tokens = _safe_int(payload[USAGE_KEY_INPUT_TOKENS], usage.input_tokens)
    if USAGE_KEY_OUTPUT_TOKENS in payload:
        usage.output_tokens = _safe_int(payload[USAGE_KEY_OUTPUT_TOKENS], usage.output_tokens)
    if USAGE_KEY_CACHE_CREATION_INPUT_TOKENS in payload:
        usage.cache_creation_input_tokens = _safe_int(
            payload[USAGE_KEY_CACHE_CREATION_INPUT_TOKENS],
            usage.cache_creation_input_tokens,
        )
    if USAGE_KEY_CACHE_READ_INPUT_TOKENS in payload:
        usage.cache_read_input_tokens = _safe_int(
            payload[USAGE_KEY_CACHE_READ_INPUT_TOKENS],
            usage.cache_read_input_tokens,
        )
    reasoning = _extract_reasoning_tokens(payload)
    if reasoning is not None:
        usage.reasoning_tokens = reasoning


def _extract_reasoning_tokens(payload: dict[str, Any]) -> int | None:
    """按别名顺序提取 reasoning token，与非流式 parser 行为对齐。"""
    for key in REASONING_TOKEN_ALIASES:
        if key not in payload:
            continue
        try:
            return int(payload[key])
        except (TypeError, ValueError):
            continue
    return None


def _safe_int(value: Any, fallback: int) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return fallback
