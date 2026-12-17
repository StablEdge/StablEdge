"""帧编解码（对齐稿 v0.1 §1.2）：`u32` 大端长度 + `u8` 帧类型 + 载荷。

- JSON 帧载荷是一个对象，必须带字符串 `kind`。
- 二进制帧载荷 = 8 字节请求 id + 4 字节 seq（大端）+ 原始字节。
- 超过单帧上限的长度头直接判协议错误，不分配内存。
"""

from __future__ import annotations

import asyncio
import json
import struct
from dataclasses import dataclass
from typing import Any

from .spec import MAX_PAYLOAD_BYTES, TYPE_BINARY, TYPE_JSON, F

# 长度头 + 帧类型、二进制块头。宽度与 spec 的一致性由单测核对。
HEAD = struct.Struct(">IB")
BINARY_HEAD = struct.Struct(">QI")


class PipeClosed(Exception):
    """对端在帧边界上关了管道。"""


class FrameError(Exception):
    """帧或消息不合法：按协议错误断开。"""


@dataclass(frozen=True, slots=True)
class Binary:
    id: int
    seq: int
    data: bytes


Frame = dict[str, Any] | Binary


def _assemble(kind: int, payload: bytes) -> bytes:
    if len(payload) > MAX_PAYLOAD_BYTES:
        raise FrameError(f"frame payload {len(payload)} bytes exceeds the {MAX_PAYLOAD_BYTES}-byte limit")
    return HEAD.pack(len(payload), kind) + payload


def encode_msg(msg: dict[str, Any]) -> bytes:
    body = json.dumps(msg, ensure_ascii=False, separators=(",", ":")).encode()
    return _assemble(TYPE_JSON, body)


def encode_binary(request_id: int, seq: int, data: bytes) -> bytes:
    return _assemble(TYPE_BINARY, BINARY_HEAD.pack(request_id, seq) + data)


async def read_frame(reader: asyncio.StreamReader) -> Frame:
    try:
        head = await reader.readexactly(HEAD.size)
    except asyncio.IncompleteReadError as exc:
        if not exc.partial:
            raise PipeClosed from None
        raise FrameError("truncated frame header") from None
    length, kind = HEAD.unpack(head)
    if length > MAX_PAYLOAD_BYTES:
        raise FrameError(f"frame length {length} exceeds the {MAX_PAYLOAD_BYTES}-byte limit")
    if kind not in (TYPE_JSON, TYPE_BINARY):
        raise FrameError(f"unknown frame type {kind:#04x}")
    try:
        payload = await reader.readexactly(length)
    except asyncio.IncompleteReadError:
        raise FrameError("truncated frame") from None
    if kind == TYPE_JSON:
        try:
            msg = json.loads(payload)
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise FrameError(f"bad json frame: {exc}") from None
        if not isinstance(msg, dict) or not isinstance(msg.get(F.KIND), str):
            raise FrameError("json frame is not an object with a kind")
        return msg
    if length < BINARY_HEAD.size:
        raise FrameError("binary frame shorter than its header")
    request_id, seq = BINARY_HEAD.unpack_from(payload)
    return Binary(request_id, seq, payload[BINARY_HEAD.size :])


def field_int(msg: dict[str, Any], name: str) -> int:
    """取一个非负整数字段；缺失或类型不对按协议错误。"""
    value = msg.get(name)
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise FrameError(f"{msg.get(F.KIND)} frame needs a non-negative integer {name}")
    return value
