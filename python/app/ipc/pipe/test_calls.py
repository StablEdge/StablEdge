from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Any

import pytest

from . import server as server_mod
from .frames import Binary
from .registry import PipeError, Registry
from .spec import ID_STEP, SIDECAR_PARITY, WINDOW, E, F, K
from .testing import FakeHost

pytestmark = pytest.mark.asyncio

FIRST = SIDECAR_PARITY
SECOND = SIDECAR_PARITY + ID_STEP
LATE_SEQ = 7


async def _started() -> tuple[FakeHost, server_mod.PipeServer]:
    host = FakeHost()
    await host.started(Registry())
    assert host.server is not None
    return host, host.server


async def _req(host: FakeHost) -> dict[str, Any]:
    frame = await host.recv()
    assert isinstance(frame, dict) and frame[F.KIND] == K.REQ, frame
    return frame


async def _stop(host: FakeHost) -> None:
    host.close()
    await host.stopped()


async def test_unary_calls_use_odd_ids_and_raise_errors() -> None:
    host, server = await _started()
    assert server_mod.current() is server
    first = asyncio.create_task(server.request("host.echo", {"a": 1}, deadline_ms=500))
    req = await _req(host)
    assert (req[F.ID], req[F.METHOD], req[F.PARAMS], req[F.DEADLINE_MS]) == (FIRST, "host.echo", {"a": 1}, 500)
    assert F.BLOB not in req
    host.send({F.KIND: K.RES, F.ID: FIRST, F.OK: {"b": 2}})
    assert await first == {"b": 2}
    second = asyncio.create_task(server.request("host.fail"))
    assert (await _req(host))[F.ID] == SECOND
    err = {F.CODE: E.UPSTREAM_PRIVATE_ADDRESS, F.MESSAGE: "no", F.DETAIL: {F.ORIGIN: "https://x"}}
    host.send({F.KIND: K.RES, F.ID: SECOND, F.ERR: err})
    with pytest.raises(PipeError) as caught:
        await second
    assert (caught.value.code, caught.value.data) == (E.UPSTREAM_PRIVATE_ADDRESS, {F.ORIGIN: "https://x"})
    await _stop(host)
    assert server_mod.current() is None


async def test_streamed_replies_arrive_in_order_and_return_credit() -> None:
    host, server = await _started()
    items: list[Any] = []

    async def consume() -> None:
        async with server.call("host.stream") as call:
            items.extend([item async for item in call])

    task = asyncio.create_task(consume())
    await _req(host)
    for seq in range(WINDOW):
        host.send_binary(FIRST, seq, bytes([seq]))
    host.send({F.KIND: K.CHUNK, F.ID: FIRST, F.SEQ: WINDOW, F.DATA: {"tail": True}})
    host.send({F.KIND: K.END, F.ID: FIRST, F.SEQ: WINDOW + 1})
    await task
    assert items == [bytes([seq]) for seq in range(WINDOW)] + [{"tail": True}]
    credits = [await host.recv() for _ in range(2)]
    assert credits == [{F.KIND: K.CREDIT, F.ID: FIRST, F.N: WINDOW // 2}] * 2
    await _stop(host)


async def test_blob_upload_waits_for_credit() -> None:
    host, server = await _started()
    extra = 3

    async def pieces() -> AsyncIterator[bytes]:
        for i in range(WINDOW + extra):
            yield bytes([i])

    task = asyncio.create_task(server.request("host.blob", blob=pieces()))
    assert (await _req(host))[F.BLOB] is True
    first = [await host.recv() for _ in range(WINDOW)]
    assert [(b.id, b.seq) for b in first if isinstance(b, Binary)] == [(FIRST, s) for s in range(WINDOW)]
    assert await host.quiet()
    host.send({F.KIND: K.CREDIT, F.ID: FIRST, F.N: WINDOW // 2})
    rest = [await host.recv() for _ in range(extra)]
    assert [b.data for b in rest if isinstance(b, Binary)] == [bytes([WINDOW + i]) for i in range(extra)]
    assert await host.recv() == {F.KIND: K.END, F.ID: FIRST, F.SEQ: WINDOW + extra}
    host.send({F.KIND: K.RES, F.ID: FIRST, F.OK: None})
    assert await task is None
    await _stop(host)


async def test_leaving_early_cancels_and_late_frames_are_dropped() -> None:
    host, server = await _started()
    got = asyncio.Event()

    async def take_one() -> None:
        async with server.call("host.stream") as call:
            async for _ in call:
                got.set()
                break

    task = asyncio.create_task(take_one())
    await _req(host)
    host.send_binary(FIRST, 0, b"x")
    await task
    assert await host.recv() == {F.KIND: K.CANCEL, F.ID: FIRST}
    # 宿主那边已在途的帧到了也只是丢掉，不算协议错误。
    host.send_binary(FIRST, LATE_SEQ, b"y")
    host.send({F.KIND: K.RES, F.ID: FIRST, F.ERR: {F.CODE: E.CANCELLED, F.MESSAGE: "c"}})
    assert await host.quiet()
    assert got.is_set() and not host.task.done()  # type: ignore[union-attr]
    await _stop(host)


async def test_seq_gaps_close_the_pipe() -> None:
    host, server = await _started()
    task = asyncio.create_task(server.request("host.stream"))
    await _req(host)
    host.send_binary(FIRST, 1, b"skipped seq 0")
    await host.stopped()
    with pytest.raises(PipeError) as caught:
        await task
    assert caught.value.code == E.PEER_GONE


async def test_pipe_close_fails_inflight_and_new_calls() -> None:
    host, server = await _started()
    task = asyncio.create_task(server.request("host.hang"))
    await _req(host)
    await _stop(host)
    for pending in (task, server.request("host.late")):
        with pytest.raises(PipeError) as caught:
            await pending
        assert caught.value.code == E.PEER_GONE
