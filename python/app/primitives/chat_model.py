"""聊天模型外壳基类（业务代码统一从这里 import）。

实现是 ``app.primitives._native.chat_model.ChatModel``，以 ``BaseChatModel`` 名字导出，调用方不改。
"""

from __future__ import annotations

from app.primitives._native.chat_model import ChatModel as BaseChatModel

__all__ = ["BaseChatModel"]
