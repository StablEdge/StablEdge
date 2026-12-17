"""OpenAI Responses SSE 字节流 → ``LlmStreamEvent`` 原始事件序列。

本模块只做 SSE 协议层解析（与 ``general_messages.llm_stream_parser`` 同构）。
事件级语义转换（``response.*`` -> Anthropic 风格 ``message_*`` / ``content_block_*``）
由 ``stream_event_converter.py`` 完成。

SSE 协议规范要点：
  * ``event:`` 行携带事件名
  * ``data:`` 行可能出现多次，需要拼接
  * 空行（``\\n``）是事件分隔符，触发当前累积 data 的 flush
  * ``:`` 开头的行是 SSE 注释，应忽略
  * ``data: [DONE]`` 是终止哨兵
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
)


async def parse_stream(
    raw_lines: AsyncIterator[str],
) -> AsyncIterator[LlmStreamEvent]:
    """将原始 SSE 行流解析为 ``LlmStreamEvent`` 迭代器（事件名保持上游原样）。

    ``raw_lines`` 通常来自 ``httpx.Response.aiter_lines()``。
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
        return LlmStreamEvent(event_type="__done__", data={SSE_INTERNAL_DONE_KEY: True})

    try:
        parsed = json.loads(data_str)
    except json.JSONDecodeError:
        return LlmStreamEvent(
            event_type=event_name or "unknown",
            data={SSE_INTERNAL_INVALID_JSON_KEY: True, "raw": data_str[:1000]},
        )

    if not isinstance(parsed, dict):
        return LlmStreamEvent(
            event_type=event_name or "unknown",
            data={SSE_INTERNAL_NON_DICT_KEY: True, "raw": parsed},
        )

    resolved_event = event_name or str(parsed.get("type") or "unknown")
    return LlmStreamEvent(event_type=resolved_event, data=parsed)


def extract_response_metadata(
    events: list[LlmStreamEvent],
) -> dict[str, Any]:
    """便利函数：从已收集的 Responses 原生事件中提取最终 response metadata。

    供测试与 adapter 使用，不参与生产链路核心逻辑。
    """
    metadata: dict[str, Any] = {}
    for event in events:
        if event.event_type in ("response.created", "response.in_progress"):
            response = event.data.get("response")
            if isinstance(response, dict):
                if response.get("id"):
                    metadata["response_id"] = str(response["id"])
                if response.get("status"):
                    metadata["status"] = str(response["status"])
        elif event.event_type in (
            "response.completed",
            "response.incomplete",
            "response.failed",
        ):
            response = event.data.get("response")
            if isinstance(response, dict):
                if response.get("id"):
                    metadata["response_id"] = str(response["id"])
                if response.get("status"):
                    metadata["status"] = str(response["status"])
                if isinstance(response.get("usage"), dict):
                    metadata["usage"] = response["usage"]
    return metadata
