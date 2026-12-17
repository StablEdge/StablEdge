"""本机断网时的网络轮询：不计重试、不换模型，恢复后原样重发。

状态机（由 ``llm_retry.ainvoke_with_retry`` 在捕获异常时驱动）::

    调用失败 ──非传输层错误──▶ 原有重试 / 兜底路径
       │
       └─传输层错误（ConnectError / DNS / 网络不可达）
             │
             ├─ TCP 探测 DAB 主机成功 ──▶ 视为在线（上游问题），走原有重试 / 兜底
             │
             └─ 探测失败 ──▶ 发 ``network_wait`` ──▶ 每 ``NETWORK_POLL_INTERVAL_SECONDS`` 探测一次
                                 ├─ 恢复 ──▶ 发 ``network_restored``，原样重发（不计重试）
                                 ├─ 取消 ──▶ CancelledError 原样透传（sleep 是 await 点）
                                 └─ 超过 ``NETWORK_WAIT_MAX_SECONDS`` ──▶ 原错误打上离线标记抛出
"""

from __future__ import annotations

import asyncio
import errno
import logging
import socket
import time
from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import urlsplit

import httpx

from app.agent.custom_event_dispatch import emit_custom_event
from app.agent.model_failover_constants import (
    CUSTOM_EVENT_NETWORK_RESTORED,
    CUSTOM_EVENT_NETWORK_WAIT,
    HTTP_DEFAULT_PORT,
    HTTPS_DEFAULT_PORT,
    NETWORK_OFFLINE_ATTR,
    NETWORK_POLL_INTERVAL_SECONDS,
    NETWORK_PROBE_TIMEOUT_SECONDS,
    NETWORK_WAIT_MAX_SECONDS,
    URL_SCHEME_HTTP,
)

logger = logging.getLogger(__name__)

_MS_PER_SECOND = 1000
_UNREACHABLE_ERRNOS = frozenset(
    {
        errno.ENETUNREACH,
        errno.EHOSTUNREACH,
        errno.ENETDOWN,
        errno.ECONNREFUSED,
    }
)
_NETWORK_EXCEPTION_TYPES: tuple[type[BaseException], ...] = (
    httpx.ConnectError,
    httpx.ConnectTimeout,
    socket.gaierror,
)

Probe = Callable[[], Awaitable[bool]]


def is_network_transport_error(exc: BaseException) -> bool:
    """异常链里是否有"请求没能连上对端"的传输层错误（连接失败 / DNS 失败 / 网络不可达）。

    读超时、连接中途断开不算：那说明网络是通的，属于上游问题，交给普通重试。
    """
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, _NETWORK_EXCEPTION_TYPES):
            return True
        if isinstance(current, OSError) and current.errno in _UNREACHABLE_ERRNOS:
            return True
        current = current.__cause__ or current.__context__
    return False


async def _probe_target() -> tuple[str, int] | None:
    from app.credentials import try_dab_context

    dab = await try_dab_context()
    if dab is None:
        return None
    parts = urlsplit(dab.api_base)
    if not parts.hostname:
        return None
    default_port = HTTP_DEFAULT_PORT if parts.scheme == URL_SCHEME_HTTP else HTTPS_DEFAULT_PORT
    return parts.hostname, parts.port or default_port


async def probe_online(timeout: float = NETWORK_PROBE_TIMEOUT_SECONDS) -> bool:
    """对 DAB 主机做一次 TCP 握手探测；拿不到目标地址时按在线处理（无法判定就不拦）。"""
    target = await _probe_target()
    if target is None:
        return True
    host, port = target
    try:
        _reader, writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=timeout)
    except (TimeoutError, OSError):
        return False
    writer.close()
    try:
        await writer.wait_closed()
    except OSError:
        logger.debug("network probe close failed", exc_info=True)
    return True


async def wait_for_network(
    exc: BaseException,
    *,
    source: str,
    config: Any = None,
    probe: Probe | None = None,
    poll_interval: float | None = None,
    max_wait: float | None = None,
) -> bool:
    """传输层失败后的离线判定与轮询。

    :returns: ``False`` = 探测在线，调用方走原有重试；``True`` = 曾离线且已恢复，调用方原样重发。
    :raises: 等待超时时把 *exc* 打上 ``NETWORK_OFFLINE_ATTR`` 后原样抛出；取消时透传
        ``CancelledError``。
    """
    check = probe or probe_online
    poll_interval = NETWORK_POLL_INTERVAL_SECONDS if poll_interval is None else poll_interval
    max_wait = NETWORK_WAIT_MAX_SECONDS if max_wait is None else max_wait
    if await check():
        return False
    started_wall = time.time()
    started = time.monotonic()
    logger.warning("network offline detected (source=%s), polling every %.0fs", source, poll_interval)
    await emit_custom_event(
        CUSTOM_EVENT_NETWORK_WAIT,
        {
            "source": source,
            "started_at": int(started_wall * _MS_PER_SECOND),
            "poll_interval": poll_interval,
            "max_wait_seconds": max_wait,
        },
        config,
    )
    while time.monotonic() - started < max_wait:
        await asyncio.sleep(poll_interval)
        if await check():
            waited = time.monotonic() - started
            logger.info("network restored after %.1fs (source=%s)", waited, source)
            await emit_custom_event(
                CUSTOM_EVENT_NETWORK_RESTORED,
                {
                    "source": source,
                    "started_at": int(started_wall * _MS_PER_SECOND),
                    "restored_at": int(time.time() * _MS_PER_SECOND),
                    "waited_seconds": round(waited, 1),
                },
                config,
            )
            return True
    logger.warning("network still offline after %.0fs (source=%s), giving up", max_wait, source)
    setattr(exc, NETWORK_OFFLINE_ATTR, True)
    raise exc
