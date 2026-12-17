"""State reducer：``messages`` 键的 ``add_messages``（对齐稿 §2.3 B8、§4.1、§4.4）。

语义与 langgraph 1.2.16 ``langgraph.graph.message.add_messages``（``format=None``）逐条一致：

1. 两侧都先归一成消息对象（元组 / dict / 字符串转消息，chunk 转非 chunk）；
2. **原地**给没有 id 的消息补 ``str(uuid4())``（左右两侧都补，调用方手里的对象也会带上 id）；
3. 右侧出现 ``RemoveMessage(id=REMOVE_ALL_MESSAGES)`` 时，只保留它（最后一个）之后的消息；
4. 同 id 的新消息**原位替换**旧消息；``RemoveMessage(id)`` 删除旧消息，id 不存在时抛 ``ValueError``；
5. 其余追加到末尾。

两种引擎共用这一个函数（``AgentState.messages`` 的注解），差分时 reducer 天然一致。

本文件只通过 ``MessageLike`` 协议（``id`` / ``type``）碰消息，不 import ``langchain_core``；
唯一的框架依赖是第 1 步的归一，经 ``message_codec.coerce_messages`` 懒加载，阶段3 换实现时本文件不动。
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from typing import Any, Final

from app.agent.runtime.constants import REMOVE_ALL_MESSAGES
from app.agent.runtime.protocols import MessageLike

#: ``RemoveMessage.type`` 的取值（langchain_core 与 ``se.msg/1`` 相同）。
REMOVE_MESSAGE_TYPE: Final = "remove"

__all__ = ("REMOVE_ALL_MESSAGES", "REMOVE_MESSAGE_TYPE", "add_messages")


def _coerce(value: Any) -> list[MessageLike]:
    from app.agent.runtime.message_codec import coerce_messages  # 阶段3 替换点

    items = value if isinstance(value, list) else [value]
    return coerce_messages(items)


def _is_remove(message: MessageLike) -> bool:
    return message.type == REMOVE_MESSAGE_TYPE


def _assign_missing_ids(messages: Sequence[MessageLike]) -> None:
    for message in messages:
        if message.id is None:
            message.id = str(uuid.uuid4())


def add_messages(left: Any, right: Any) -> list[Any]:
    """按 id 合并两批消息；签名是 ``(a, b) -> c``，两种引擎都把它当二元 reducer 用。"""
    if left is None or right is None:
        received = "left" if left else "right"  # 判真值而非判 None，与 langgraph 文案逐字一致
        raise ValueError(f"Must specify non-null arguments for both 'left' and 'right'. Only received: '{received}'.")
    old = _coerce(left)
    new = _coerce(right)
    _assign_missing_ids(old)
    _assign_missing_ids(new)

    remove_all_idx: int | None = None
    for idx, message in enumerate(new):
        if _is_remove(message) and message.id == REMOVE_ALL_MESSAGES:
            remove_all_idx = idx
    if remove_all_idx is not None:
        return new[remove_all_idx + 1 :]

    merged = list(old)
    merged_by_id = {message.id: idx for idx, message in enumerate(merged)}
    ids_to_remove: set[str | None] = set()
    for message in new:
        existing_idx = merged_by_id.get(message.id)
        if existing_idx is not None:
            if _is_remove(message):
                ids_to_remove.add(message.id)
            else:
                ids_to_remove.discard(message.id)
                merged[existing_idx] = message
            continue
        if _is_remove(message):
            raise ValueError(f"Attempting to delete a message with an ID that doesn't exist ('{message.id}')")
        merged_by_id[message.id] = len(merged)
        merged.append(message)
    return [message for message in merged if message.id not in ids_to_remove]
