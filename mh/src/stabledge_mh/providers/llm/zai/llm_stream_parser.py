"""ZAI Chat Completions SSE 字节流 → ``LlmStreamEvent`` 原始事件序列。

本模块只做 SSE 协议层解析。事件级语义转换（``chat.completion.chunk`` →
Anthropic 风格 ``message_*`` / ``content_block_*``）由
``stream_event_converter.py`` 完成。

ZAI Chat Completions SSE 协议要点（智谱《对话补全》API 文档流式 ``ChatCompletionChunk``
schema，与 OpenAI 流式 wire 完全一致）：
  * 不发 ``event:`` 行；所有 chunk 以 ``data: {json}`` 单行回传
  * 空行（``\\n``）是事件分隔符，触发 ``data`` flush
  * ``data: [DONE]`` 是终止哨兵
  * usage 统计放在最后一个 chunk 的 ``usage`` 字段中（与 OpenAI 默认略有差异：
    ZAI 不强制要求客户端 opt-in ``stream_options.include_usage``，但本仓库仍
    显式上送以保证兼容性）
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

from stabledge_mh.domain.models.llm_result import LlmStreamEvent

from .constants import (
    SSE_DONE_SENTINEL,
    SSE_FIELD_COMMENT,
    SSE_FIELD_DATA,
    SSE_FIELD_EVENT,
    SSE_INTERNAL_DONE_KEY,
    SSE_INTERNAL_INVALID_JSON_KEY,
    SSE_INTERNAL_NON_DICT_KEY,
    SSE_INTERNAL_RAW_KEY,
    SSE_INTERNAL_RAW_TRUNCATE_BYTES,
)

DEFAULT_UNKNOWN_EVENT = "unknown"
DEFAULT_CHUNK_EVENT = "chunk"
DEFAULT_DONE_EVENT = "__done__"


async def parse_stream(
    raw_lines: AsyncIterator[str],
) -> AsyncIterator[LlmStreamEvent]:
    """将原始 SSE 行流解析为 ``LlmStreamEvent`` 迭代器。

    ``raw_lines`` 通常来自 ``httpx.Response.aiter_lines()``，每个元素是去掉换行符
    的一行字符串（空字符串代表事件分隔符）。

    对 Chat Completions 而言 ``event:`` 行通常不出现；若出现也会保留事件名以兼容
    vendor 扩展（例如 ``event: error``）。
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
                if event.data.get(SSE_INTERNAL_DONE_KEY) is True:
                    done_reached = True
                    break
            current_event = None
            data_buffer = []
            continue

        if line.startswith(SSE_FIELD_COMMENT) and not line.startswith(SSE_FIELD_DATA):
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
        return LlmStreamEvent(
            event_type=DEFAULT_DONE_EVENT,
            data={SSE_INTERNAL_DONE_KEY: True},
        )

    try:
        parsed = json.loads(data_str)
    except json.JSONDecodeError:
        return LlmStreamEvent(
            event_type=event_name or DEFAULT_UNKNOWN_EVENT,
            data={
                SSE_INTERNAL_INVALID_JSON_KEY: True,
                SSE_INTERNAL_RAW_KEY: data_str[:SSE_INTERNAL_RAW_TRUNCATE_BYTES],
            },
        )

    if not isinstance(parsed, dict):
        return LlmStreamEvent(
            event_type=event_name or DEFAULT_UNKNOWN_EVENT,
            data={SSE_INTERNAL_NON_DICT_KEY: True, SSE_INTERNAL_RAW_KEY: parsed},
        )

    if event_name:
        resolved_event = event_name
    elif isinstance(parsed.get("error"), dict):
        resolved_event = "error"
    else:
        resolved_event = DEFAULT_CHUNK_EVENT
    return LlmStreamEvent(event_type=resolved_event, data=parsed)


def extract_response_metadata(
    events: list[LlmStreamEvent],
) -> dict[str, Any]:
    """便利函数：从已收集的 chunk 事件中提取最终元数据（仅供测试 / adapter 辅助）。"""
    metadata: dict[str, Any] = {}
    for event in events:
        data = event.data
        if not isinstance(data, dict):
            continue
        rid = data.get("id")
        if isinstance(rid, str) and rid:
            metadata["response_id"] = rid
        if isinstance(data.get("usage"), dict):
            metadata["usage"] = data["usage"]
        choices = data.get("choices")
        if isinstance(choices, list) and choices:
            choice = choices[0]
            if isinstance(choice, dict):
                finish_reason = choice.get("finish_reason")
                if finish_reason is not None:
                    metadata["finish_reason"] = str(finish_reason)
    return metadata
