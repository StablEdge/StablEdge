"""消息编解码 ``se.msg/1``（对齐稿 §5.2、§11.2）。

格式由我们定义，形状与 langchain_core 1.7 ``messages_to_dict`` 逐字节一致（旧检查点由它写出）::

    {"type": "<msg.type>", "data": <该消息全部字段，按类声明顺序>}

例如 AI 消息：``{"type":"ai","data":{"content","additional_kwargs","response_metadata","type",
"name","id","tool_calls":[{...,"type":"tool_call"}],"invalid_tool_calls","usage_metadata"}}``。

- 写：子代理检查点、黄金文件、以后 Rust 侧都按这个形状；改形状必须升 schema。
- 读：接受上面的形状，也接受历史版本缺字段的形状（缺的取默认值）；未知 ``type`` 抛 ``ValueError``。
- 消息类从 ``app.primitives.messages`` 取（阶段3 起是自研类型），本文件只管格式；换类型不影响格式和测试。
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any, Final

from app.primitives.messages import (
    AIMessage,
    AIMessageChunk,
    BaseMessage,
    ChatMessage,
    ChatMessageChunk,
    FunctionMessage,
    FunctionMessageChunk,
    HumanMessage,
    HumanMessageChunk,
    RemoveMessage,
    SystemMessage,
    SystemMessageChunk,
    ToolMessage,
    ToolMessageChunk,
    convert_to_messages,
    message_chunk_to_message,
)

KEY_TYPE: Final = "type"
KEY_DATA: Final = "data"

_CLASS_BY_TYPE: Final[Mapping[str, type[BaseMessage]]] = {
    "human": HumanMessage,
    "ai": AIMessage,
    "system": SystemMessage,
    "chat": ChatMessage,
    "function": FunctionMessage,
    "tool": ToolMessage,
    "remove": RemoveMessage,
    "AIMessageChunk": AIMessageChunk,
    "HumanMessageChunk": HumanMessageChunk,
    "FunctionMessageChunk": FunctionMessageChunk,
    "ToolMessageChunk": ToolMessageChunk,
    "SystemMessageChunk": SystemMessageChunk,
    "ChatMessageChunk": ChatMessageChunk,
}


def encode_message(message: BaseMessage) -> dict[str, Any]:
    return {KEY_TYPE: message.type, KEY_DATA: message.model_dump()}


def encode_messages(messages: Iterable[BaseMessage]) -> list[dict[str, Any]]:
    return [encode_message(message) for message in messages]


def decode_message(payload: Mapping[str, Any]) -> BaseMessage:
    message_type = payload.get(KEY_TYPE)
    cls = _CLASS_BY_TYPE.get(message_type) if isinstance(message_type, str) else None
    if cls is None:
        raise ValueError(f"Got unexpected message type: {message_type}")
    data = payload.get(KEY_DATA)
    if not isinstance(data, Mapping):
        raise ValueError(f"Message payload of type {message_type!r} has no data object")
    return cls(**dict(data))


def decode_messages(payloads: Iterable[Mapping[str, Any]]) -> list[BaseMessage]:
    return [decode_message(payload) for payload in payloads]


def coerce_messages(items: Iterable[Any]) -> list[BaseMessage]:
    """``messages`` reducer 的入参归一（``runtime/reducers.py`` 调用）。

    与 langgraph ``add_messages`` 开头一致：元组 / dict / 字符串转成消息对象，chunk 转成对应的非 chunk 类
    （例如 ``AIMessageChunk`` → ``AIMessage``）。已是普通消息的原样返回，不复制。
    """
    return [message_chunk_to_message(message) for message in convert_to_messages(list(items))]
