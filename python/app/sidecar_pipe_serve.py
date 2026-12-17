"""sidecar 正式入口的会话部分：在宿主的私有管道上跑 FastAPI 应用（对齐稿 v0.1 §2.2、§4.2）。

`app.main` 先接管 stdio、同步发 `hello`，做完重型 import 后调 [`serve`]：

1. 起管道会话；warmup 里跑 lifespan 启动、把应用登记成管道方法 `http`，然后会话发 `ready`。
2. 宿主发 `note{method: shutdown}`（或关 stdin、管道断）后会话结束，在途请求一律取消。
3. 收尾沿用原来 `/system/shutdown` 的规矩：先叫醒长轮询，lifespan 清理限时
   （`CLEANUP_BUDGET_SECS`），再起退出看门狗；宿主等 3 s 不退就 kill。

`ready` 之后宿主开始心跳：这里同时起事件循环看门狗（卡顿时把调用栈写进日志），并在后台线程里预先
建好技能注册表，首次对话不用再等整读技能文件（`skills.shared_async`）。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from app import sidecar_shutdown
from app.ipc.pipe import FdSink, PipeServer, open_reader
from app.ipc.pipe.asgi import AsgiApp, register_asgi
from app.ipc.pipe.lifespan import AsgiLifespan
from app.ipc.pipe.loop_watchdog import LoopWatchdog
from app.ipc.pipe.registry import DEFAULT_REGISTRY, Registry
from app.ipc.pipe.spec import M

logger = logging.getLogger(__name__)


class _PipeExit:
    """给 `sidecar_shutdown` 登记的「可退出的服务」：置 `should_exit` 即结束管道会话。"""

    def __init__(self, server: PipeServer) -> None:
        self._server = server
        self._should_exit = False

    @property
    def should_exit(self) -> bool:
        return self._should_exit

    @should_exit.setter
    def should_exit(self, value: bool) -> None:
        self._should_exit = value
        if value:
            self._server.stop()


async def serve(
    app: AsgiApp,
    rpc_in: int,
    rpc_out: int,
    *,
    registry: Registry = DEFAULT_REGISTRY,
    sidecar_version: str = "",
) -> None:
    lifespan = AsgiLifespan(app)

    def on_shutdown(_params: Any) -> None:
        logger.info("sidecar pipe: host asked to shut down")
        sidecar_shutdown.request_exit()

    server = PipeServer(
        open_reader(rpc_in),
        FdSink(rpc_out),
        registry,
        sidecar_version=sidecar_version,
        announce_hello=False,
        notes={M.SHUTDOWN: on_shutdown},
    )
    sidecar_shutdown.register(_PipeExit(server))
    watchdog = LoopWatchdog()
    background: list[asyncio.Task[None]] = []

    async def after_ready() -> None:
        await server.ready.wait()
        watchdog.start()
        from app.skills.shared_async import ensure_shared_registry

        try:
            await ensure_shared_registry()
        except Exception:
            logger.warning("sidecar pipe: skill registry prewarm failed", exc_info=True)

    async def warmup() -> None:
        await lifespan.startup()
        register_asgi(registry, app, lifespan.state)
        background.append(asyncio.create_task(after_ready()))

    try:
        await server.serve(warmup)
    finally:
        watchdog.stop()
        for task in background:
            task.cancel()
        # 管道断或 stdin EOF（宿主没了）也走同一条退出路径，防止成为孤儿。
        sidecar_shutdown.request_exit()
        await sidecar_shutdown.run_cleanup(lifespan.shutdown())
        sidecar_shutdown.arm_exit_watchdog()
