"""不经 uvicorn 时自己驱动 ASGI 的 lifespan（启动、关闭两段）。

FastAPI 的 `lifespan` 上下文原来由 uvicorn 在开始收请求前、退出前各调一次；管道模式没有 uvicorn，
由 `app.main` 在发 `ready` 前调 `startup()`、退出前调 `shutdown()`。lifespan 返回的状态（如果有）
放在 `state` 里，`register_asgi` 每个请求拷一份进 scope，和 uvicorn 的行为一致。
"""

from __future__ import annotations

import asyncio
from typing import Any, Final

from .asgi import ASGI_VERSION, AsgiApp, Message

_STARTUP: Final = "lifespan.startup"
_SHUTDOWN: Final = "lifespan.shutdown"
_FAILED_SUFFIX: Final = ".failed"


class LifespanError(RuntimeError):
    """应用报告 lifespan 启动或关闭失败。"""


class AsgiLifespan:
    def __init__(self, app: AsgiApp) -> None:
        self._app = app
        self.state: dict[str, Any] = {}
        self._inbox: asyncio.Queue[Message] = asyncio.Queue()
        self._outbox: asyncio.Queue[Message] = asyncio.Queue()
        self._task: asyncio.Task[None] | None = None

    async def _step(self, event: str) -> None:
        assert self._task is not None
        await self._inbox.put({"type": event})
        getter = asyncio.ensure_future(self._outbox.get())
        await asyncio.wait({getter, self._task}, return_when=asyncio.FIRST_COMPLETED)
        if not getter.done():
            getter.cancel()
            # 应用没回就结束了：抛它的异常，或者它不支持 lifespan。
            exc = None if self._task.cancelled() else self._task.exception()
            raise LifespanError(f"{event}: app exited without answering") from exc
        reply = getter.result()
        if reply["type"].endswith(_FAILED_SUFFIX):
            raise LifespanError(f"{event}: {reply.get('message', '')}")

    async def startup(self) -> None:
        scope = {"type": "lifespan", "asgi": dict(ASGI_VERSION), "state": self.state}
        self._task = asyncio.create_task(self._app(scope, self._inbox.get, self._outbox.put))
        await self._step(_STARTUP)

    async def shutdown(self) -> None:
        if self._task is None or self._task.done():
            return
        await self._step(_SHUTDOWN)
        await self._task
