"""跨进程冒烟用的最小 sidecar：`python -m app.ipc.pipe.smoke`。

宿主侧的 `sidecar::pipe::smoke_tests`（默认 ignore）spawn 它，走真实的匿名管道验证 stdio 接管、
握手、一问一答、流和附件。正式入口接入 main 之前，这也是 stdio 接管在 Windows 上的唯一实测点。
"""

from __future__ import annotations

import asyncio
from typing import Any

from .registry import CallContext, Registry
from .server import PipeServer
from .stdio import FdSink, open_reader, take_over_stdio

SMOKE_TIMEOUT_S = 30
SMOKE_VERSION = "smoke"


def _registry() -> Registry:
    registry = Registry()

    async def echo(params: dict, ctx: CallContext) -> Any:
        print("stdout must not reach the pipe")
        return params

    async def count(params: dict, ctx: CallContext):
        for i in range(int(params.get("n", 0))):
            yield {"i": i}
        yield bytes(range(256))

    async def blob_len(params: dict, ctx: CallContext) -> Any:
        assert ctx.blob is not None
        size = 0
        async for data in ctx.blob:
            size += len(data)
        return {"len": size}

    async def start() -> dict:
        return {"version": SMOKE_VERSION}

    registry.register("echo", echo, timeout_s=SMOKE_TIMEOUT_S)
    registry.register("count", count, kind="stream", timeout_s=SMOKE_TIMEOUT_S)
    registry.register("blob.len", blob_len, timeout_s=SMOKE_TIMEOUT_S)
    registry.register_component("smoke", start)
    return registry


async def _main(rpc_in: int, rpc_out: int) -> None:
    server = PipeServer(open_reader(rpc_in), FdSink(rpc_out), _registry(), sidecar_version=SMOKE_VERSION)
    await server.serve()


if __name__ == "__main__":
    fds = take_over_stdio()
    asyncio.run(_main(*fds))
