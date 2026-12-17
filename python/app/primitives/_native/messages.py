"""消息类型（复刻 langchain_core 1.7 的类层次与校验）。

类层次、字段声明顺序、``type`` 取值和校验器决定了 ``model_dump()`` 的输出，也就是 se.msg/1 落盘格式，
由黄金样本 ``messages.json`` / ``chunk_merge.json`` 锁定，改动前先看黄金样本。
本文件的分片合并规则与校验逻辑派生自 langchain_core（MIT License, Copyright (c) LangChain, Inc.）。
"""

from __future__ import annotations

import json
import logging
from typing import Any, Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from .ai_chunk_merge import add_ai_message_chunks
from .constants import LEGACY_TOOL_CALLS_KEY, STATUS_ERROR
from .merge import merge_content, merge_dicts, merge_obj, parse_partial_json
from .message_types import (
    InvalidToolCall,
    ToolCall,
    ToolCallChunk,
    UsageMetadata,
    default_tool_chunk_parser,
    default_tool_parser,
    invalid_tool_call,
    tool_call,
    tool_call_chunk,
)

logger = logging.getLogger(__name__)

Content = str | list[str | dict[Any, Any]]


class TextAccessor(str):
    """``message.text`` 的返回值：本身是 str，也兼容旧写法 ``message.text()``。"""

    __slots__ = ()

    def __call__(self) -> str:
        return str(self)


class BaseMessage(BaseModel):
    content: Content
    additional_kwargs: dict[Any, Any] = Field(default_factory=dict)
    response_metadata: dict[Any, Any] = Field(default_factory=dict)
    type: str
    name: str | None = None
    id: str | None = Field(default=None, coerce_numbers_to_str=True)

    model_config = ConfigDict(extra="allow")

    def __init__(self, content: Content | None = None, content_blocks: list[Any] | None = None, **kwargs: Any) -> None:
        super().__init__(content=content_blocks if content_blocks is not None else content, **kwargs)

    @property
    def text(self) -> TextAccessor:
        if isinstance(self.content, str):
            return TextAccessor(self.content)
        parts = [
            block if isinstance(block, str) else block["text"]
            for block in self.content
            if isinstance(block, str) or (block.get("type") == "text" and isinstance(block.get("text"), str))
        ]
        return TextAccessor("".join(parts))


class BaseMessageChunk(BaseMessage):
    def __add__(self, other: Any) -> BaseMessageChunk:
        if isinstance(other, BaseMessageChunk):
            return self.__class__(
                id=self.id,
                type=self.type,
                content=merge_content(self.content, other.content),
                additional_kwargs=merge_dicts(self.additional_kwargs, other.additional_kwargs),
                response_metadata=merge_dicts(self.response_metadata, other.response_metadata),
            )
        if isinstance(other, list) and all(isinstance(o, BaseMessageChunk) for o in other):
            return self.__class__(
                id=self.id,
                content=merge_content(self.content, *(o.content for o in other)),
                additional_kwargs=merge_dicts(self.additional_kwargs, *(o.additional_kwargs for o in other)),
                response_metadata=merge_dicts(self.response_metadata, *(o.response_metadata for o in other)),
            )
        msg = f'unsupported operand type(s) for +: "{self.__class__.__name__}" and "{other.__class__.__name__}"'
        raise TypeError(msg)


class HumanMessage(BaseMessage):
    type: Literal["human"] = "human"


class HumanMessageChunk(HumanMessage, BaseMessageChunk):
    type: Literal["HumanMessageChunk"] = "HumanMessageChunk"  # type: ignore[assignment]


class SystemMessage(BaseMessage):
    type: Literal["system"] = "system"


class SystemMessageChunk(SystemMessage, BaseMessageChunk):
    type: Literal["SystemMessageChunk"] = "SystemMessageChunk"  # type: ignore[assignment]


class ChatMessage(BaseMessage):
    role: str
    type: Literal["chat"] = "chat"


class ChatMessageChunk(ChatMessage, BaseMessageChunk):
    type: Literal["ChatMessageChunk"] = "ChatMessageChunk"  # type: ignore[assignment]

    def __add__(self, other: Any) -> BaseMessageChunk:
        if isinstance(other, ChatMessageChunk) and self.role != other.role:
            msg = "Cannot concatenate ChatMessageChunks with different roles."
            raise ValueError(msg)
        if isinstance(other, BaseMessageChunk):
            return self.__class__(
                role=self.role,
                content=merge_content(self.content, other.content),
                additional_kwargs=merge_dicts(self.additional_kwargs, other.additional_kwargs),
                response_metadata=merge_dicts(self.response_metadata, other.response_metadata),
                id=self.id,
            )
        return super().__add__(other)


class FunctionMessage(BaseMessage):
    name: str  # type: ignore[assignment]
    type: Literal["function"] = "function"


class FunctionMessageChunk(FunctionMessage, BaseMessageChunk):
    type: Literal["FunctionMessageChunk"] = "FunctionMessageChunk"  # type: ignore[assignment]

    def __add__(self, other: Any) -> BaseMessageChunk:
        if isinstance(other, FunctionMessageChunk):
            if self.name != other.name:
                msg = "Cannot concatenate FunctionMessageChunks with different names."
                raise ValueError(msg)
            return self.__class__(
                name=self.name,
                content=merge_content(self.content, other.content),
                additional_kwargs=merge_dicts(self.additional_kwargs, other.additional_kwargs),
                response_metadata=merge_dicts(self.response_metadata, other.response_metadata),
                id=self.id,
            )
        return super().__add__(other)


class ToolOutputMixin:
    """工具直接返回这类对象时原样作为工具结果，不再包一层 ToolMessage。"""


class ToolMessage(BaseMessage, ToolOutputMixin):
    tool_call_id: str
    type: Literal["tool"] = "tool"
    artifact: Any = None
    status: Literal["success", "error"] = "success"
    additional_kwargs: dict[Any, Any] = Field(default_factory=dict, repr=False)
    response_metadata: dict[Any, Any] = Field(default_factory=dict, repr=False)

    @model_validator(mode="before")
    @classmethod
    def coerce_args(cls, values: dict[str, Any]) -> dict[str, Any]:
        content = values["content"]
        if isinstance(content, tuple):
            content = list(content)
        if not isinstance(content, str | list):
            values["content"] = str(content)
        elif isinstance(content, list):
            values["content"] = [x if isinstance(x, str | dict) else str(x) for x in content]
        if isinstance(values["tool_call_id"], UUID | int | float):
            values["tool_call_id"] = str(values["tool_call_id"])
        return values


class ToolMessageChunk(ToolMessage, BaseMessageChunk):
    type: Literal["ToolMessageChunk"] = "ToolMessageChunk"  # type: ignore[assignment]

    def __add__(self, other: Any) -> BaseMessageChunk:
        if isinstance(other, ToolMessageChunk):
            if self.tool_call_id != other.tool_call_id:
                msg = "Cannot concatenate ToolMessageChunks with different names."
                raise ValueError(msg)
            return self.__class__(
                tool_call_id=self.tool_call_id,
                content=merge_content(self.content, other.content),
                artifact=merge_obj(self.artifact, other.artifact),
                additional_kwargs=merge_dicts(self.additional_kwargs, other.additional_kwargs),
                response_metadata=merge_dicts(self.response_metadata, other.response_metadata),
                id=self.id,
                status=STATUS_ERROR if STATUS_ERROR in {self.status, other.status} else self.status,
            )
        return super().__add__(other)


class RemoveMessage(BaseMessage):
    type: Literal["remove"] = "remove"

    def __init__(self, id: str, **kwargs: Any) -> None:  # noqa: A002 — 字段名就叫 id
        if kwargs.pop("content", None):
            msg = "RemoveMessage does not support 'content' field."
            raise ValueError(msg)
        super().__init__("", id=id, **kwargs)


class AIMessage(BaseMessage):
    tool_calls: list[ToolCall] = []
    invalid_tool_calls: list[InvalidToolCall] = []
    usage_metadata: UsageMetadata | None = None
    type: Literal["ai"] = "ai"

    def __init__(self, content: Content | None = None, content_blocks: list[Any] | None = None, **kwargs: Any) -> None:
        if content_blocks is not None:
            calls = [block for block in content_blocks if block.get("type") == "tool_call"]
            if calls and "tool_calls" not in kwargs:
                kwargs["tool_calls"] = calls
            super().__init__(content=content_blocks, **kwargs)
        else:
            super().__init__(content=content, **kwargs)

    @model_validator(mode="before")
    @classmethod
    def _backwards_compat_tool_calls(cls, values: dict[str, Any]) -> Any:
        """``tool_calls`` 等都没给时从旧式 ``additional_kwargs.tool_calls`` 补；再把三类调用都规整成标准字典。"""
        no_structured = not any(values.get(k) for k in ("tool_calls", "invalid_tool_calls", "tool_call_chunks"))
        raw = values.get("additional_kwargs", {}).get(LEGACY_TOOL_CALLS_KEY) if no_structured else None
        if raw:
            try:
                if issubclass(cls, AIMessageChunk):
                    values["tool_call_chunks"] = default_tool_chunk_parser(raw)
                else:
                    values["tool_calls"], values["invalid_tool_calls"] = default_tool_parser(raw)
            except Exception:  # noqa: BLE001 — 旧格式解析失败就当没有
                logger.debug("Failed to parse tool calls", exc_info=True)
        if calls := values.get("tool_calls"):
            values["tool_calls"] = [tool_call(**_without(c, "type", "extras")) for c in calls]
        if invalid := values.get("invalid_tool_calls"):
            values["invalid_tool_calls"] = [invalid_tool_call(**_without(c, "type")) for c in invalid]
        if chunks := values.get("tool_call_chunks"):
            values["tool_call_chunks"] = [tool_call_chunk(**_without(c, "type")) for c in chunks]
        return values


class AIMessageChunk(AIMessage, BaseMessageChunk):
    type: Literal["AIMessageChunk"] = "AIMessageChunk"  # type: ignore[assignment]
    tool_call_chunks: list[ToolCallChunk] = []
    chunk_position: Literal["last"] | None = None

    @model_validator(mode="after")
    def init_tool_calls(self) -> Self:
        """没有分片就由 tool_calls 生成分片；有分片就由分片宽松解析出 tool_calls（解析不成的进 invalid）。"""
        if not self.tool_call_chunks:
            chunks = [
                tool_call_chunk(name=c["name"], args=json.dumps(c["args"]), id=c["id"], index=None)
                for c in self.tool_calls
            ]
            chunks += [
                tool_call_chunk(name=c["name"], args=c["args"], id=c["id"], index=None)
                for c in self.invalid_tool_calls
            ]
            if chunks:
                self.tool_call_chunks = chunks
            return self
        calls: list[ToolCall] = []
        invalid: list[InvalidToolCall] = []
        for chunk in self.tool_call_chunks:
            try:
                args = parse_partial_json(chunk["args"]) if chunk["args"] else {}
            except Exception:  # noqa: BLE001 — 解析不成就进 invalid
                args = None
            if isinstance(args, dict):
                calls.append(tool_call(name=chunk["name"] or "", args=args, id=chunk["id"]))
            else:
                invalid.append(invalid_tool_call(name=chunk["name"], args=chunk["args"], id=chunk["id"], error=None))
        self.tool_calls = calls
        self.invalid_tool_calls = invalid
        return self

    def __add__(self, other: Any) -> BaseMessageChunk:
        if isinstance(other, AIMessageChunk):
            return add_ai_message_chunks(self, other)
        if isinstance(other, list | tuple) and all(isinstance(o, AIMessageChunk) for o in other):
            return add_ai_message_chunks(self, *other)
        return super().__add__(other)


def _without(call: dict[str, Any], *keys: str) -> dict[str, Any]:
    return {k: v for k, v in call.items() if k not in keys}
