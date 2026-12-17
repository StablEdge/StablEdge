"""代理模型的流式输出接到事件总线（阶段2 对齐稿 §3.4）。

改造前，``model_*`` 事件由 LC 的回调链在 ``astream_events`` 下生成；总线下由这里逐条复刻：

1. 每个分片一次 ``model_delta``，**包括** content 为空的 tool_call / thinking / 旁路分片；事件里放的是
   ``AIMessageChunk``（``generation.message``），不是 ``ChatGenerationChunk``：消费端按消息读 content 等字段；
2. 分片交给 LC 之前先写 ``message.id = "lc_run--<run_id>"``（LC 只在 id 为空时才补），最终进 state 的
   消息 id 就和 ``model_start.run_id`` 对得上，后台压缩切点照旧能反查（F4）；
3. 流结束后再补一个空的 ``chunk_position="last"`` 分片（只发事件，不交给 LC：LC 自己会补）。

出错发 ``model_error``（消费端不出帧）后原样上抛。不在总线上时 ``emit`` 什么也不做。
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterator
from typing import Any

from app.agent.eventbus.model_events import ModelRun
from app.primitives.messages import AIMessageChunk
from app.primitives.outputs import ChatGenerationChunk

#: LC 的 ``AIMessageChunk.chunk_position`` 取值：流的最后一个分片。
_LAST_CHUNK_POSITION = "last"


class _Tap:
    def __init__(self, model: str) -> None:
        self.run = ModelRun(model)
        self._last: ChatGenerationChunk | None = None

    def see(self, chunk: ChatGenerationChunk) -> ChatGenerationChunk:
        if chunk.message.id is None:
            chunk.message.id = self.run.message_id
        self.run.delta(chunk.message)
        self._last = chunk
        return chunk

    def finish(self) -> None:
        last = self._last
        if last is not None and isinstance(last.message, AIMessageChunk) and not last.message.chunk_position:
            empty: Any = "" if isinstance(last.message.content, str) else []
            closing = AIMessageChunk(content=empty, chunk_position=_LAST_CHUNK_POSITION, id=self.run.message_id)
            self.run.delta(closing)
        # 聚合后的消息由 LC 交给调用方；这里不再聚合一遍（消费端不读 model_end 的 message）。
        self.run.end(None)


async def bus_astream(model: str, chunks: AsyncIterator[ChatGenerationChunk]) -> AsyncIterator[ChatGenerationChunk]:
    tap = _Tap(model)
    tap.run.start()
    try:
        async for chunk in chunks:
            yield tap.see(chunk)
    except GeneratorExit:
        raise
    except BaseException as exc:  # 含取消：同 LC 在 CancelledError 上也发 on_llm_error
        tap.run.error(exc)
        raise
    tap.finish()


def bus_stream(model: str, chunks: Iterator[ChatGenerationChunk]) -> Iterator[ChatGenerationChunk]:
    tap = _Tap(model)
    tap.run.start()
    try:
        for chunk in chunks:
            yield tap.see(chunk)
    except GeneratorExit:
        raise
    except BaseException as exc:
        tap.run.error(exc)
        raise
    tap.finish()
