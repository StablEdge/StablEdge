from __future__ import annotations

import asyncio
import os
from typing import Any

import pytest

from .frames import Binary, PipeClosed, read_frame
from .registry import CallContext, PipeError, Registry
from .server import hello_message, write_hello
from .spec import CHUNK_BYTES, PROTOCOL_VERSION, WINDOW, E, F, K, M
from .testing import FakeHost, eventually

pytestmark = pytest.mark.asyncio


def _methods() -> Registry:
    registry = Registry()

    async def echo(params: dict, ctx: CallContext) -> Any:
        return params

    async def biz(params: dict, ctx: CallContext) -> Any:
        raise PipeError("BIZ_FAILED", "nope", {"status": 409})

    async def boom(params: dict, ctx: CallContext) -> Any:
        raise RuntimeError("secret stack detail")

    async def blob_len(params: dict, ctx: CallContext) -> Any:
        assert ctx.blob is not None
        size = 0
        async for data in ctx.blob:
            size += len(data)
        return {"len": size}

    registry.register("echo", echo, timeout_s=10)
    registry.register("biz", biz, timeout_s=10)
    registry.register("boom", boom, timeout_s=10)
    registry.register("blob.len", blob_len, timeout_s=10)
    return registry


async def _results(host: FakeHost, count: int) -> dict[int, dict]:
    got: dict[int, dict] = {}
    while len(got) < count:
        frame = await host.recv()
        assert isinstance(frame, dict) and frame[F.KIND] == K.RES, frame
        got[frame[F.ID]] = frame
    return got


async def test_hello_components_ready_and_queued_requests() -> None:
    registry = _methods()
    gate = asyncio.Event()

    async def fast() -> dict:
        return {F.VERSION: "1"}

    async def slow() -> dict:
        await asyncio.sleep(0.2)
        return {F.VERSION: "2"}

    async def broken() -> dict:
        raise RuntimeError("no")

    for name, start in (("fast", fast), ("slow", slow), ("broken", broken)):
        registry.register_component(name, start)
    host = FakeHost()
    host.start(registry, gate.wait, sidecar_version="t", component_timeout_s=0.05)
    hello = await host.recv()
    assert hello[F.KIND] == K.HELLO and hello[F.PROTOCOL_VERSION] == PROTOCOL_VERSION
    host.req(0, "echo", {"early": True})
    assert await host.quiet()
    gate.set()
    ready = await host.recv()
    assert ready[F.KIND] == K.READY
    components = ready[F.COMPONENTS]
    assert components["fast"] == {F.OK: True, F.VERSION: "1"}
    assert components["slow"][F.CODE] == E.COMPONENT_START_TIMEOUT
    assert components["broken"] == {F.OK: False, F.CODE: E.INTERNAL, F.MESSAGE: components["broken"][F.MESSAGE]}
    assert (await host.recv())[F.OK] == {"early": True}
    late = await host.recv()
    assert late[F.KIND] == K.NOTE and late[F.METHOD] == M.COMPONENT_READY
    assert late[F.PARAMS] == {F.NAME: "slow", F.REPORT: {F.OK: True, F.VERSION: "2"}}
    host.close()
    await host.stopped()


async def test_unary_results_and_errors() -> None:
    host = FakeHost()
    await host.started(_methods())
    for request_id, method in enumerate(("echo", "biz", "boom", "missing")):
        host.req(request_id * 2, method, {"x": 1})
    got = await _results(host, 4)
    assert got[0][F.OK] == {"x": 1}
    assert got[2][F.ERR] == {F.CODE: "BIZ_FAILED", F.MESSAGE: "nope", F.DETAIL: {"status": 409}}
    assert got[4][F.ERR][F.CODE] == E.INTERNAL
    assert "secret" not in got[4][F.ERR][F.MESSAGE]
    assert got[6][F.ERR][F.CODE] == E.METHOD_NOT_FOUND
    host.close()
    await host.stopped()


async def test_stream_waits_for_credit() -> None:
    registry = Registry()
    extra = 8

    async def count(params: dict, ctx: CallContext):
        for i in range(WINDOW + extra):
            yield {"i": i}
        yield bytes(CHUNK_BYTES + 1)

    registry.register("count", count, kind="stream", timeout_s=10)
    host = FakeHost()
    await host.started(registry)
    host.req(0, "count")
    seqs = [(await host.recv())[F.SEQ] for _ in range(WINDOW)]
    assert seqs == list(range(WINDOW))
    assert await host.quiet()
    host.send({F.KIND: K.CREDIT, F.ID: 0, F.N: WINDOW // 2})
    rest = [await host.recv() for _ in range(extra + 2)]
    assert [f[F.DATA]["i"] for f in rest[:extra]] == list(range(WINDOW, WINDOW + extra))
    binaries = rest[extra:]
    assert all(isinstance(b, Binary) for b in binaries)
    assert sum(len(b.data) for b in binaries) == CHUNK_BYTES + 1
    end = await host.recv()
    assert end == {F.KIND: K.END, F.ID: 0, F.SEQ: WINDOW + extra + 2}
    host.close()
    await host.stopped()


async def test_cancel_and_deadline() -> None:
    registry = Registry()
    state = {"started": False, "cancelled": False}

    async def hang(params: dict, ctx: CallContext) -> Any:
        state["started"] = True
        try:
            await asyncio.sleep(3600)
        except asyncio.CancelledError:
            state["cancelled"] = True
            raise

    registry.register("hang", hang, timeout_s=3600)
    host = FakeHost()
    await host.started(registry)
    host.req(0, "hang")
    await eventually(lambda: state["started"])
    host.send({F.KIND: K.CANCEL, F.ID: 0})
    assert (await host.recv())[F.ERR][F.CODE] == E.CANCELLED
    await eventually(lambda: state["cancelled"])
    # 登记 3600 s，调用方给 50 ms：按短的算。
    host.req(2, "hang", deadline_ms=50)
    res = await host.recv()
    assert res[F.ID] == 2 and res[F.ERR][F.CODE] == E.TIMEOUT
    host.close()
    await host.stopped()


async def test_blob_intake_returns_credit() -> None:
    host = FakeHost()
    await host.started(_methods())
    host.req(0, "blob.len", blob=True)
    half = WINDOW // 2
    for seq in range(half):
        host.send_binary(0, seq, b"ab")
    host.send({F.KIND: K.END, F.ID: 0, F.SEQ: half})
    assert await host.recv() == {F.KIND: K.CREDIT, F.ID: 0, F.N: half}
    assert (await host.recv())[F.OK] == {"len": 2 * half}
    host.close()
    await host.stopped()


async def test_ping_then_protocol_error_ends_the_session() -> None:
    host = FakeHost()
    await host.started(_methods())
    host.send({F.KIND: K.NOTE, F.METHOD: M.PING})
    assert await host.recv() == {F.KIND: K.NOTE, F.METHOD: M.PONG, F.PARAMS: None}
    # 偶数 id 归宿主，宿主不会给自己的 id 回 res。
    host.send({F.KIND: K.RES, F.ID: 4, F.OK: None})
    await host.stopped()
    with pytest.raises(PipeClosed):
        await read_frame(host.from_sidecar)


async def test_host_eof_cancels_inflight_requests() -> None:
    registry = Registry()
    state = {"cancelled": False}

    async def hang(params: dict, ctx: CallContext) -> Any:
        try:
            await asyncio.sleep(3600)
        except asyncio.CancelledError:
            state["cancelled"] = True
            raise

    registry.register("hang", hang, timeout_s=3600)
    host = FakeHost()
    await host.started(registry)
    host.req(0, "hang")
    await asyncio.sleep(0)
    host.close()
    await host.stopped()
    await eventually(lambda: state["cancelled"])


async def test_shutdown_note_goes_to_its_handler_and_stop_ends_the_session() -> None:
    notes: list[Any] = []
    host = FakeHost()
    host.start(_methods(), notes={M.SHUTDOWN: notes.append}, announce_hello=False)
    assert (await host.recv())[F.KIND] == K.READY  # 入口已自己发过 hello，这里不再发
    host.send({F.KIND: K.NOTE, F.METHOD: "no.such.note", F.PARAMS: None})
    host.send({F.KIND: K.NOTE, F.METHOD: M.SHUTDOWN, F.PARAMS: {"reason": "quit"}})
    await eventually(lambda: notes == [{"reason": "quit"}])
    assert host.server is not None
    host.server.stop()
    await host.stopped()


async def test_write_hello_writes_one_complete_hello_frame() -> None:
    read_fd, write_fd = os.pipe()
    try:
        write_hello(write_fd, sidecar_version="9.9", features=("x",))
        data = os.read(read_fd, 1 << 16)
    finally:
        os.close(read_fd)
        os.close(write_fd)
    reader = asyncio.StreamReader()
    reader.feed_data(data)
    reader.feed_eof()
    hello = await read_frame(reader)
    assert isinstance(hello, dict)
    assert hello == hello_message("9.9", ("x",))
    with pytest.raises(PipeClosed):
        await read_frame(reader)
