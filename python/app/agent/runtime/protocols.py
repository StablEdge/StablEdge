"""Engine core 对消息对象的最小依赖（对齐稿 §3.1、§11.2）。

core 和 messages reducer 只通过这个协议碰消息，不 import ``langchain_core``：阶段1 传进来的是
LangChain ``BaseMessage``，阶段3 换成自有消息类型后只要满足这三样即可，core 不用改。
"""

from __future__ import annotations

from typing import Any, Protocol, Self, runtime_checkable


@runtime_checkable
class MessageLike(Protocol):
    #: 稳定 id；reducer 按它做同 id 原位替换。缺省时 reducer 补 ``str(uuid4())``。
    id: str | None
    #: 消息类别：``human`` / ``ai`` / ``system`` / ``tool`` / ``remove`` 等。
    type: str

    def model_copy(self, *, update: dict[str, Any] | None = None, deep: bool = False) -> Self: ...
