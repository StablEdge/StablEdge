"""消息归一与转换：各种「像消息」的输入 → 消息对象、分片 → 完整消息、消息 → 字典（复刻 langchain_core 1.7）。

报错文本与 langchain_core 逐字一致（黄金样本 ``coerce.json`` 比对异常文本）。
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Sequence
from typing import Any

from .constants import (
    ROLES_AI,
    ROLES_HUMAN,
    ROLES_SYSTEM,
    TOOL_CALL_TYPE,
    TYPE_FUNCTION,
    TYPE_HUMAN,
    TYPE_REMOVE,
    TYPE_TOOL,
)
from .messages import (
    AIMessage,
    AIMessageChunk,
    BaseMessage,
    BaseMessageChunk,
    FunctionMessage,
    HumanMessage,
    RemoveMessage,
    SystemMessage,
    ToolMessage,
)

#: 报错文本尾巴与 langchain_core 逐字一致（黄金样本比对异常文本）。
_COERCION_HELP = (
    "\nFor troubleshooting, visit: https://docs.langchain.com/oss/python/langchain/errors/MESSAGE_COERCION_FAILURE "
)
#: 序列化形式 ``{"lc": 1, "type": "constructor", "id": [..., 类名], "kwargs": {...}}`` 里的类名 → 消息 type。
_CONSTRUCTOR_NAME_TO_TYPE = {
    "HumanMessage": "human",
    "HumanMessageChunk": "human",
    "AIMessage": "ai",
    "AIMessageChunk": "ai",
    "SystemMessage": "system",
    "SystemMessageChunk": "system",
    "FunctionMessage": "function",
    "FunctionMessageChunk": "function",
    "ToolMessage": "tool",
    "ToolMessageChunk": "tool",
    "RemoveMessage": "remove",
}
_SERIALIZED_MARK = 1
_SERIALIZED_KIND = "constructor"
_EXAMPLE_KEY = "example"


def _coercion_error(message: str) -> str:
    return f"{message}{_COERCION_HELP}"


def _normalize_tool_calls(tool_calls: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for call in tool_calls:
        if "function" not in call:
            out.append(call)
            continue
        args = call["function"]["arguments"]
        if isinstance(args, str):
            args = json.loads(args, strict=False)
        out.append({"name": call["function"]["name"], "args": args, "id": call["id"], "type": TOOL_CALL_TYPE})
    return out


def _create_message_from_message_type(  # noqa: C901 — 按角色分派，逐条复刻
    message_type: str,
    content: Any,
    name: str | None = None,
    tool_call_id: str | None = None,
    tool_calls: list[dict[str, Any]] | None = None,
    id: str | None = None,  # noqa: A002
    **additional_kwargs: Any,
) -> BaseMessage:
    kwargs: dict[str, Any] = {}
    if name is not None:
        kwargs["name"] = name
    if tool_call_id is not None:
        kwargs["tool_call_id"] = tool_call_id
    if additional_kwargs:
        if response_metadata := additional_kwargs.pop("response_metadata", None):
            kwargs["response_metadata"] = response_metadata
        kwargs["additional_kwargs"] = additional_kwargs
        additional_kwargs.update(additional_kwargs.pop("additional_kwargs", {}))
    if id is not None:
        kwargs["id"] = id
    if tool_calls is not None:
        kwargs["tool_calls"] = _normalize_tool_calls(tool_calls)
    if message_type in ROLES_HUMAN or message_type in ROLES_AI:
        if example := kwargs.get("additional_kwargs", {}).pop(_EXAMPLE_KEY, False):
            kwargs[_EXAMPLE_KEY] = example
        cls = HumanMessage if message_type in ROLES_HUMAN else AIMessage
        return cls(content=content, **kwargs)
    if message_type in ROLES_SYSTEM:
        return SystemMessage(content=content, **kwargs)
    if message_type == TYPE_FUNCTION:
        return FunctionMessage(content=content, **kwargs)
    if message_type == TYPE_TOOL:
        artifact = kwargs.get("additional_kwargs", {}).pop("artifact", None)
        status = kwargs.get("additional_kwargs", {}).pop("status", None)
        if status is not None:
            kwargs["status"] = status
        return ToolMessage(content=content, artifact=artifact, **kwargs)
    if message_type == TYPE_REMOVE:
        return RemoveMessage(**kwargs)
    msg = (
        f"Unexpected message type: '{message_type}'. Use one of 'human', 'user', 'ai', 'assistant', "
        "'function', 'tool', 'system', or 'developer'."
    )
    raise ValueError(_coercion_error(msg))


def _is_serialized(message: dict[str, Any]) -> bool:
    return (
        message.get("lc") == _SERIALIZED_MARK
        and message.get("type") == _SERIALIZED_KIND
        and isinstance(message.get("id"), list)
        and bool(message["id"])
        and isinstance(message.get("kwargs"), dict)
    )


def _convert_to_message(message: Any) -> BaseMessage:
    if isinstance(message, BaseMessage):
        return message
    if isinstance(message, Sequence):
        if isinstance(message, str):
            return _create_message_from_message_type(TYPE_HUMAN, message)
        try:
            message_type_str, template = message
        except ValueError as e:
            msg = "Message as a sequence must be (role string, template)"
            raise NotImplementedError(msg) from e
        return _create_message_from_message_type(message_type_str, template)
    if isinstance(message, dict):
        if _is_serialized(message):
            mapped = _CONSTRUCTOR_NAME_TO_TYPE.get(message["id"][-1])
            if mapped is not None:
                return _convert_to_message({"type": mapped, **message["kwargs"]})
        msg_kwargs = message.copy()
        try:
            try:
                msg_type = msg_kwargs.pop("role")
            except KeyError:
                msg_type = msg_kwargs.pop("type")
            msg_content = msg_kwargs.pop("content") or ""
        except KeyError as e:
            msg = f"Message dict must contain 'role' and 'content' keys, got {message}"
            raise ValueError(_coercion_error(msg)) from e
        return _create_message_from_message_type(msg_type, msg_content, **msg_kwargs)
    msg = f"Unsupported message type: {type(message)}"
    raise NotImplementedError(_coercion_error(msg))


def convert_to_messages(messages: Iterable[Any]) -> list[BaseMessage]:
    return [_convert_to_message(m) for m in messages]


def message_chunk_to_message(chunk: BaseMessage) -> BaseMessage:
    """分片 → 对应的完整消息类（类层次里分片类的第一个父类）；``extra`` 字段不带过去，与 LC 一致。"""
    if not isinstance(chunk, BaseMessageChunk):
        return chunk
    ignore_keys = {"type"}
    if isinstance(chunk, AIMessageChunk):
        ignore_keys |= {"tool_call_chunks", "chunk_position"}
    fields = {k: v for k, v in chunk.__dict__.items() if k not in ignore_keys}
    return chunk.__class__.__mro__[1](**fields)


def message_to_dict(message: BaseMessage) -> dict[str, Any]:
    return {"type": message.type, "data": message.model_dump()}


def messages_to_dict(messages: Sequence[BaseMessage]) -> list[dict[str, Any]]:
    return [message_to_dict(m) for m in messages]
