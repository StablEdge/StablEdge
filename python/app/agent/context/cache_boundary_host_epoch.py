"""主对话 cache 边界提交时弄清 Host 已存的 epoch：先看 409 错误体，旧 Host 没带才读一次 Host。

409 里的 ``stored_epoch`` 是 Host 在 CAS 裁决的同一事务里读到的值；读路由可能和提交一样堵着（11-19 现场两边
都超时），能不读就不读。调用方见 `cache_boundary_persist`。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import httpx

from .cache_boundary_constants import HOST_CONFLICT_STORED_EPOCH_FIELD, HOST_ERROR_FIELD, MIN_VALID_EPOCH


async def read_stored_epoch(proxy: Any, thread_id: str) -> int:
    """读一次 Host 已存的 epoch；读失败或结果不可用时为 0。"""
    try:
        state = await proxy.read_cache_boundary(thread_id)
        return int(state.get("cache_epoch") or 0) if isinstance(state, Mapping) else 0
    except (httpx.HTTPError, ValueError, TypeError):
        return 0


def conflict_stored_epoch(conflict: httpx.HTTPStatusError) -> int | None:
    """Host 在 409 错误体里带回的已存 epoch；旧 Host 不带或解析不了时为 None（调用方再读一次 Host）。"""
    try:
        body = conflict.response.json()
    except ValueError:
        return None
    error = body.get(HOST_ERROR_FIELD) if isinstance(body, Mapping) else None
    stored = error.get(HOST_CONFLICT_STORED_EPOCH_FIELD) if isinstance(error, Mapping) else None
    # bool 是 int 的子类，单独排除。
    if isinstance(stored, bool) or not isinstance(stored, int) or stored < MIN_VALID_EPOCH:
        return None
    return stored


async def conflict_or_read_epoch(proxy: Any, thread_id: str, conflict: httpx.HTTPStatusError) -> int:
    """409 后 Host 实际停在哪：优先用 409 里带的（不再排队读 Host），没有才读；读也失败时为 0。"""
    stored = conflict_stored_epoch(conflict)
    return stored if stored is not None else await read_stored_epoch(proxy, thread_id)
