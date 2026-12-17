"""消息里的结构化字段：工具调用、工具调用分片、无效工具调用、用量（字段与键顺序同 langchain_core 1.7）。

TypedDict 的键顺序就是 ``model_dump()`` 的输出顺序，属于 se.msg/1 格式的一部分，不要调整。
"""

from __future__ import annotations

import json
import logging
from typing import Any, Literal, NotRequired

from typing_extensions import TypedDict

from .constants import INVALID_TOOL_CALL_TYPE, TOOL_CALL_CHUNK_TYPE, TOOL_CALL_TYPE

logger = logging.getLogger(__name__)


class ToolCall(TypedDict):
    name: str
    args: dict[str, Any]
    id: str | None
    type: NotRequired[Literal["tool_call"]]


class ToolCallChunk(TypedDict):
    name: str | None
    args: str | None
    id: str | None
    index: int | None
    type: NotRequired[Literal["tool_call_chunk"]]


class InvalidToolCall(TypedDict):
    type: Literal["invalid_tool_call"]
    id: str | None
    name: str | None
    args: str | None
    error: str | None
    index: NotRequired[int | str]
    extras: NotRequired[dict[str, Any]]


class InputTokenDetails(TypedDict, total=False):
    audio: int
    cache_creation: int
    cache_read: int


class OutputTokenDetails(TypedDict, total=False):
    audio: int
    reasoning: int


class UsageMetadata(TypedDict):
    input_tokens: int
    output_tokens: int
    total_tokens: int
    input_token_details: NotRequired[InputTokenDetails]
    output_token_details: NotRequired[OutputTokenDetails]


# 下面三个构造函数是仅限关键字参数：多余或缺少的键抛 TypeError（消息构造时原样冒出去，与 LC 一致）。
def tool_call(*, name: str, args: dict[str, Any], id: str | None) -> ToolCall:  # noqa: A002 — 字段名就叫 id
    return ToolCall(name=name, args=args, id=id, type=TOOL_CALL_TYPE)


def tool_call_chunk(
    *,
    name: str | None = None,
    args: str | None = None,
    id: str | None = None,  # noqa: A002
    index: int | None = None,
) -> ToolCallChunk:
    return ToolCallChunk(name=name, args=args, id=id, index=index, type=TOOL_CALL_CHUNK_TYPE)


def invalid_tool_call(
    *,
    name: str | None = None,
    args: str | None = None,
    id: str | None = None,  # noqa: A002
    error: str | None = None,
) -> InvalidToolCall:
    return InvalidToolCall(name=name, args=args, id=id, error=error, type=INVALID_TOOL_CALL_TYPE)


def default_tool_parser(raw_tool_calls: list[dict[str, Any]]) -> tuple[list[ToolCall], list[InvalidToolCall]]:
    """旧式 OpenAI ``additional_kwargs.tool_calls`` → (能解析的, 解析失败的)。"""
    tool_calls: list[ToolCall] = []
    invalid_tool_calls: list[InvalidToolCall] = []
    for raw in raw_tool_calls:
        if "function" not in raw:
            continue
        function_name = raw["function"]["name"]
        try:
            function_args = json.loads(raw["function"]["arguments"])
            tool_calls.append(tool_call(name=function_name or "", args=function_args or {}, id=raw.get("id")))
        except json.JSONDecodeError:
            invalid_tool_calls.append(
                invalid_tool_call(name=function_name, args=raw["function"]["arguments"], id=raw.get("id"), error=None)
            )
    return tool_calls, invalid_tool_calls


def default_tool_chunk_parser(raw_tool_calls: list[dict[str, Any]]) -> list[ToolCallChunk]:
    chunks: list[ToolCallChunk] = []
    for raw in raw_tool_calls:
        if "function" not in raw:
            function_args = None
            function_name = None
        else:
            function_args = raw["function"]["arguments"]
            function_name = raw["function"]["name"]
        chunks.append(tool_call_chunk(name=function_name, args=function_args, id=raw.get("id"), index=raw.get("index")))
    return chunks
