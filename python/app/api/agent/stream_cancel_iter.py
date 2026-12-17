"""把"对一个异步迭代器逐项取值、但随时可被 cancel_event 硬中断"的逻辑收敛到一处。

**为什么需要硬中断**：`_react_event_stream` 原先只在事件流的每个
yield 边界检查 `cancel_event.is_set()`。当模型处于长思考 / 工具长执行（对上游
DAB 的一次 HTTP 流可能几十秒不 yield）时，`cancel_event` 已被 set，但
`__anext__` 仍卡在 `await` 上，前端点 Stop 后要等下一个事件边界才真正停下——
表现为"Stop 失效"。

**实现要点（必须在单个 task 内驱动整条生成器）**：图的事件流（总线 scope、
运行上下文）跨 yield 边界依赖 contextvars / task-local 状态。若对每个
`__anext__` 各起一个 task，会让上下文在 yield 之间断裂（每个 task 拿到的是
创建时的 `copy_context()` 浅拷贝，生成器内对 contextvar 的写入无法跨 `__anext__`
传递），导致流式产出错乱甚至无输出。因此这里用与 `stream_heartbeat.with_heartbeat`
相同的"单生产者 task + 队列"模式：**整条**事件流在一个后台 task 里
跑完，消费者只在队列取值处与 cancel 竞速；cancel 命中时直接 `producer.cancel()`，
CancelledError 注入到事件流当前 `await` 点，触发其 finally 清理、
关闭与上游 DAB/MH 的连接。
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterable, AsyncIterator
from typing import Any

# 队列哨兵：标记生产者已结束（正常耗尽或异常）。
_DONE = object()


async def iterate_until_cancel(
    aiter: AsyncIterable[Any],
    cancel_event: asyncio.Event,
    *,
    thread_id: str,
    log: logging.Logger,
) -> AsyncIterator[Any]:
    """逐项 yield `aiter`；`cancel_event` 触发时硬中断后台生产者并返回。

    - 正常耗尽 → 静默返回，由调用方决定收尾帧。
    - `aiter` 抛业务异常 → 原样向上传播，由调用方的 `except` 翻译为 error 帧。
    - cancel 先到 → 取消整条生产者 task（连带关闭上游流），记一条 info 后返回；
      调用方据 `cancel_event.is_set()` 补发 aborted done。
    """
    queue: asyncio.Queue[tuple[bool, Any]] = asyncio.Queue()
    producer_error: list[BaseException] = []

    async def _produce() -> None:
        try:
            async for item in aiter:
                await queue.put((False, item))
        except asyncio.CancelledError:
            raise
        except BaseException as exc:  # noqa: BLE001 - 透传给消费者翻译为 error 帧
            producer_error.append(exc)
        finally:
            await queue.put((True, _DONE))

    producer = asyncio.create_task(_produce())
    cancel_task: asyncio.Task[bool] = asyncio.ensure_future(cancel_event.wait())
    try:
        while True:
            # cancel 已就绪则不再放行任何已入队事件（保持"取消即停"的确定性，
            # 含取消先于首个事件的边界）；producer 由 finally 统一取消。
            if cancel_event.is_set():
                return
            get_task: asyncio.Task[tuple[bool, Any]] = asyncio.ensure_future(queue.get())
            done, _pending = await asyncio.wait(
                {get_task, cancel_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            if get_task in done:
                is_done, item = get_task.result()
                if is_done:
                    if producer_error:
                        raise producer_error[0]
                    return
                yield item
                continue
            # cancel 先到：丢弃挂起的取值，硬取消整条生产者，关闭上游连接后返回。
            get_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await get_task
            log.info("React stream hard-cancelled mid-await: thread_id=%s", thread_id)
            return
    finally:
        if not cancel_task.done():
            cancel_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await cancel_task
        if not producer.done():
            producer.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await producer


__all__ = ["iterate_until_cancel"]
