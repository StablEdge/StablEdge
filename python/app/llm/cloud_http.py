"""访问云端后端（``dab.api_base`` / LLM 代理）的共享 httpx 连接池。

逐请求 ``httpx.AsyncClient()`` 每次都要重新 DNS + TCP + TLS 握手，LLM 主调用
每轮都付这笔开销。这里按 ``(事件循环, 超时配置)`` 缓存客户端：

- httpx 连接绑定创建它的事件循环，跨循环复用会挂死，所以按循环隔离；
- 超时在构造时给定，调用点的请求参数保持不变；
- ``async with cloud_client(...)`` 退出时不关闭连接池，只清掉响应带回的
  cookie，保持与逐请求客户端一致的无状态语义。

进程退出时由 :func:`close_cloud_clients` 统一关闭。
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx

_TimeoutKey = tuple[float | None, float | None, float | None, float | None]

_clients: dict[_TimeoutKey, httpx.AsyncClient] = {}
_clients_loop: asyncio.AbstractEventLoop | None = None


def _timeout_key(timeout: float | httpx.Timeout) -> _TimeoutKey:
    t = timeout if isinstance(timeout, httpx.Timeout) else httpx.Timeout(timeout)
    return (t.connect, t.read, t.write, t.pool)


def _shared_client(timeout: float | httpx.Timeout) -> httpx.AsyncClient:
    global _clients_loop
    loop = asyncio.get_running_loop()
    if _clients_loop is not loop:
        _clients.clear()
        _clients_loop = loop
    key = _timeout_key(timeout)
    client = _clients.get(key)
    if client is None or getattr(client, "is_closed", False):
        client = httpx.AsyncClient(timeout=timeout)
        _clients[key] = client
    return client


@asynccontextmanager
async def cloud_client(*, timeout: float | httpx.Timeout) -> AsyncIterator[httpx.AsyncClient]:
    client = _shared_client(timeout)
    try:
        yield client
    finally:
        cookies = getattr(client, "cookies", None)
        if cookies is not None:
            cookies.clear()


async def close_cloud_clients() -> None:
    global _clients_loop
    clients = list(_clients.values())
    _clients.clear()
    _clients_loop = None
    for client in clients:
        if not getattr(client, "is_closed", True):
            await client.aclose()
