from __future__ import annotations

import asyncio

import pytest

from .frames import BINARY_HEAD, HEAD, Binary, FrameError, PipeClosed, encode_binary, encode_msg, read_frame
from .registry import Registry
from .spec import BINARY_ID_BYTES, BINARY_SEQ_BYTES, LEN_PREFIX_BYTES, MAX_PAYLOAD_BYTES, TYPE_JSON, F, K


def _reader(data: bytes) -> asyncio.StreamReader:
    reader = asyncio.StreamReader()
    reader.feed_data(data)
    reader.feed_eof()
    return reader


def test_struct_widths_match_the_protocol() -> None:
    assert HEAD.size == LEN_PREFIX_BYTES + 1
    assert BINARY_HEAD.size == BINARY_ID_BYTES + BINARY_SEQ_BYTES


@pytest.mark.asyncio
async def test_frames_round_trip() -> None:
    msg = {F.KIND: K.CHUNK, F.ID: 3, F.SEQ: 0, F.DATA: {"text": "你好"}}
    assert await read_frame(_reader(encode_msg(msg))) == msg
    frame = await read_frame(_reader(encode_binary(2**64 - 2, 9, b"abc")))
    assert frame == Binary(2**64 - 2, 9, b"abc")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "raw",
    [
        HEAD.pack(MAX_PAYLOAD_BYTES + 1, TYPE_JSON),
        HEAD.pack(0, 0x7F),
        HEAD.pack(9, TYPE_JSON) + b"{",
        HEAD.pack(2, TYPE_JSON) + b"[]",
        HEAD.pack(2, TYPE_JSON) + b"{}",
        HEAD.pack(3, TYPE_JSON + 1) + b"\0\0\0",
        HEAD.pack(1, TYPE_JSON)[:3],
    ],
)
async def test_bad_frames_are_protocol_errors(raw: bytes) -> None:
    with pytest.raises(FrameError):
        await read_frame(_reader(raw))


@pytest.mark.asyncio
async def test_clean_eof_is_pipe_closed() -> None:
    with pytest.raises(PipeClosed):
        await read_frame(_reader(b""))


def test_oversized_payload_is_refused() -> None:
    with pytest.raises(FrameError):
        encode_binary(0, 0, bytes(MAX_PAYLOAD_BYTES))


def test_duplicate_registration_is_refused() -> None:
    registry = Registry()

    async def handler(params: dict, ctx: object) -> dict:
        return params

    async def start() -> dict:
        return {}

    registry.register("a", handler, timeout_s=1)
    registry.register_component("c", start)
    with pytest.raises(ValueError):
        registry.register("a", handler, timeout_s=1)
    with pytest.raises(ValueError):
        registry.register("b", handler, timeout_s=0)
    with pytest.raises(ValueError):
        registry.register_component("c", start)
