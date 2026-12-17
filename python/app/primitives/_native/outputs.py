"""模型输出容器：``ChatGeneration`` / ``ChatGenerationChunk`` / ``ChatResult``（字段与 langchain_core 1.7 同名）。

模型外壳子类的 ``_astream`` 逐个产出 ``ChatGenerationChunk``，``_agenerate`` 返回 ``ChatResult``；
``generation_info`` 会并进消息的 ``response_metadata``（生产代码目前不填它）。
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel

from .merge import merge_dicts
from .messages import BaseMessage, BaseMessageChunk


class ChatGeneration(BaseModel):
    message: BaseMessage
    generation_info: dict[str, Any] | None = None


class ChatGenerationChunk(ChatGeneration):
    message: BaseMessageChunk

    def __add__(self, other: Any) -> ChatGenerationChunk:
        if isinstance(other, ChatGenerationChunk):
            info = merge_dicts(self.generation_info or {}, other.generation_info or {})
            return ChatGenerationChunk(message=self.message + other.message, generation_info=info or None)
        if isinstance(other, list) and all(isinstance(x, ChatGenerationChunk) for x in other):
            info = merge_dicts(self.generation_info or {}, *[c.generation_info for c in other if c.generation_info])
            return ChatGenerationChunk(message=self.message + [c.message for c in other], generation_info=info or None)
        msg = f"unsupported operand type(s) for +: '{type(self)}' and '{type(other)}'"
        raise TypeError(msg)


class ChatResult(BaseModel):
    generations: list[ChatGeneration]
    llm_output: dict[str, Any] | None = None


def merged_response_metadata(generation: ChatGeneration) -> dict[str, Any]:
    """``generation_info`` 与消息自带的 ``response_metadata`` 合并，后者优先。"""
    return {**(generation.generation_info or {}), **generation.message.response_metadata}
