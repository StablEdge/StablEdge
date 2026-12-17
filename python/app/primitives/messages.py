"""消息类型与转换（业务代码统一从这里 import）。

实现在 ``app.primitives._native``（行为以 langchain_core 1.7 为准，由黄金样本锁定）。
"""

from __future__ import annotations

from app.primitives._native.message_convert import (
    convert_to_messages,
    message_chunk_to_message,
    message_to_dict,
    messages_to_dict,
)
from app.primitives._native.message_types import InvalidToolCall, ToolCall, ToolCallChunk, UsageMetadata
from app.primitives._native.messages import (
    AIMessage,
    AIMessageChunk,
    BaseMessage,
    BaseMessageChunk,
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
)

__all__ = [
    "AIMessage",
    "AIMessageChunk",
    "BaseMessage",
    "BaseMessageChunk",
    "ChatMessage",
    "ChatMessageChunk",
    "FunctionMessage",
    "FunctionMessageChunk",
    "HumanMessage",
    "HumanMessageChunk",
    "InvalidToolCall",
    "RemoveMessage",
    "SystemMessage",
    "SystemMessageChunk",
    "ToolCall",
    "ToolCallChunk",
    "ToolMessage",
    "ToolMessageChunk",
    "UsageMetadata",
    "convert_to_messages",
    "message_chunk_to_message",
    "message_to_dict",
    "messages_to_dict",
]
