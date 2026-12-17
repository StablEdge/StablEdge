"""聊天模型外壳：输入归一、流式分片补 id 与收尾分片、聚合成最终消息、``bind`` 绑定参数（复刻 langchain_core 1.7
``BaseChatModel.astream`` / ``ainvoke`` 的可观察行为，不含回调、缓存、限速、追踪）。

子类只实现 ``_astream``（逐个产出 ``ChatGenerationChunk``）和 ``_agenerate``（非流式，返回 ``ChatResult``）。可观察行为：

- 分片没有 id 时补 ``lc_run--<run_id>``；最后一个分片没标 ``chunk_position`` 时追加一个空的 ``last`` 分片；
- ``ainvoke`` 走流式时把全部分片聚合后转成 ``AIMessage``，id 同上；走非流式时 id 补 ``lc_run--<run_id>-0``；
- 消息的 ``response_metadata`` = ``generation_info`` 并上消息自带的（后者优先）；
- 是否走流式：显式传了 ``stream`` 就听它；否则构造时显式给了 ``streaming`` 就听它；否则不流式。
  子类可以重写 ``_should_stream``（代理模型按「在不在事件总线上」决定）。

模型事件不在这里发：子类在 ``_astream`` 外面包一层事件总线（``llm/proxy/model_bus``）。
本文件派生自 langchain_core（MIT License, Copyright (c) LangChain, Inc.）。
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator, Sequence
from typing import Any

from pydantic import BaseModel, ConfigDict

from .config import RunnableConfig, ensure_config
from .constants import CHUNK_POSITION_LAST, LC_ID_PREFIX
from .message_convert import convert_to_messages, message_chunk_to_message
from .messages import AIMessageChunk, BaseMessage, HumanMessage
from .outputs import ChatGenerationChunk, ChatResult, merged_response_metadata

_STREAMING_FIELD = "streaming"
_STREAM_KWARG = "stream"
_NO_CHUNKS = "No generation chunks were returned"


def run_message_id(run_id: uuid.UUID) -> str:
    return f"{LC_ID_PREFIX}-{run_id}"


def to_messages(model_input: Any) -> list[BaseMessage]:
    if isinstance(model_input, str):
        return [HumanMessage(content=model_input)]
    if isinstance(model_input, Sequence):
        return convert_to_messages(model_input)
    msg = f"Invalid input type {type(model_input)}. Must be a PromptValue, str, or list of BaseMessages."
    raise ValueError(msg)


def _tail_chunk(last: AIMessageChunk, message_id: str) -> AIMessageChunk | None:
    if last.chunk_position:
        return None
    empty: str | list[Any] = "" if isinstance(last.content, str) else []
    return AIMessageChunk(content=empty, chunk_position=CHUNK_POSITION_LAST, id=message_id)


def _new_run_id(config: RunnableConfig) -> uuid.UUID:
    run_id = config.pop("run_id", None)
    return run_id if isinstance(run_id, uuid.UUID) else uuid.uuid4()


class ChatModel(BaseModel):
    """模型外壳基类；``bind`` 返回绑定了调用参数的 ``BoundChatModel``。"""

    tags: list[str] | None = None
    metadata: dict[str, Any] | None = None
    disable_streaming: bool = False

    model_config = ConfigDict(arbitrary_types_allowed=True, protected_namespaces=())

    async def _astream(
        self, messages: list[BaseMessage], stop: list[str] | None = None, **kwargs: Any
    ) -> AsyncIterator[ChatGenerationChunk]:
        raise NotImplementedError
        yield  # pragma: no cover — 让本方法成为异步生成器

    async def _agenerate(self, messages: list[BaseMessage], stop: list[str] | None = None, **kwargs: Any) -> ChatResult:
        raise NotImplementedError

    def bind(self, **kwargs: Any) -> BoundChatModel:
        return BoundChatModel(bound=self, kwargs=kwargs)

    def get_name(self) -> str:
        return type(self).__name__

    def _should_stream(self, **kwargs: Any) -> bool:
        if self.disable_streaming:
            return False
        if _STREAM_KWARG in kwargs:
            return bool(kwargs[_STREAM_KWARG])
        if _STREAMING_FIELD in self.model_fields_set:
            streaming = getattr(self, _STREAMING_FIELD, None)
            if isinstance(streaming, bool):
                return streaming
        return False

    async def _stream_chunks(
        self, messages: list[BaseMessage], run_id: uuid.UUID, stop: list[str] | None, **kwargs: Any
    ) -> AsyncIterator[AIMessageChunk]:
        """``_astream`` 的分片补 id 后逐个产出，最后按需追加空的收尾分片。"""
        message_id = run_message_id(run_id)
        last: AIMessageChunk | None = None
        async for generation in self._astream(messages, stop=stop, **kwargs):
            chunk = generation.message
            if not isinstance(chunk, AIMessageChunk):
                msg = f"Model stream must yield AIMessageChunk, got {type(chunk).__name__}"
                raise TypeError(msg)
            if chunk.id is None:
                chunk.id = message_id
            chunk.response_metadata = merged_response_metadata(generation)
            last = chunk
            yield chunk
        if last is not None and (tail := _tail_chunk(last, message_id)) is not None:
            yield tail

    async def astream(
        self,
        input: Any,  # noqa: A002 — 参数名沿用
        config: RunnableConfig | None = None,
        *,
        stop: list[str] | None = None,
        **kwargs: Any,
    ) -> AsyncIterator[AIMessageChunk]:
        if not self._should_stream(**{**kwargs, "stream": True}):
            yield await self.ainvoke(input, config, stop=stop, **kwargs)  # type: ignore[misc]
            return
        run_id = _new_run_id(ensure_config(config))
        produced = False
        async for chunk in self._stream_chunks(to_messages(input), run_id, stop, **kwargs):
            produced = True
            yield chunk
        if not produced:
            raise ValueError(_NO_CHUNKS)

    async def ainvoke(
        self,
        input: Any,  # noqa: A002 — 参数名沿用
        config: RunnableConfig | None = None,
        *,
        stop: list[str] | None = None,
        **kwargs: Any,
    ) -> BaseMessage:
        run_id = _new_run_id(ensure_config(config))
        return await self._ainvoke_messages(to_messages(input), run_id, stop, **kwargs)

    async def _ainvoke_messages(
        self, messages: list[BaseMessage], run_id: uuid.UUID, stop: list[str] | None, **kwargs: Any
    ) -> BaseMessage:
        if self._should_stream(**kwargs):
            chunks = [chunk async for chunk in self._stream_chunks(messages, run_id, stop, **kwargs)]
            if not chunks:
                msg = "No generations found in stream."
                raise ValueError(msg)
            merged = chunks[0] + chunks[1:] if len(chunks) > 1 else chunks[0]
            return message_chunk_to_message(merged)
        generation = (await self._agenerate(messages, stop=stop, **kwargs)).generations[0]
        message = generation.message
        if message.id is None:
            message.id = f"{run_message_id(run_id)}-0"
        message.response_metadata = merged_response_metadata(generation)
        return message


class BoundChatModel(BaseModel):
    """绑定了调用参数（tools、tool_choice、thinking 等）的模型；再次 ``bind`` 时参数合并，后给的覆盖先给的。"""

    bound: ChatModel
    kwargs: dict[str, Any]

    model_config = ConfigDict(arbitrary_types_allowed=True)

    def bind(self, **kwargs: Any) -> BoundChatModel:
        return BoundChatModel(bound=self.bound, kwargs={**self.kwargs, **kwargs})

    def get_name(self) -> str:
        return self.bound.get_name()

    async def ainvoke(self, input: Any, config: RunnableConfig | None = None, **kwargs: Any) -> BaseMessage:
        return await self.bound.ainvoke(input, config, **{**self.kwargs, **kwargs})

    async def astream(
        self,
        input: Any,  # noqa: A002
        config: RunnableConfig | None = None,
        **kwargs: Any,
    ) -> AsyncIterator[AIMessageChunk]:
        async for chunk in self.bound.astream(input, config, **{**self.kwargs, **kwargs}):
            yield chunk

    def __getattr__(self, name: str) -> Any:
        """``bind_tools`` 等子类方法透传给被绑定的模型（LC 的 RunnableBinding 同样如此）。"""
        if name.startswith("__") or name in {"bound", "kwargs"}:
            raise AttributeError(name)
        return getattr(self.bound, name)
