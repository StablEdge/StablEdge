"""xlsx 写入能力位（附录 A.8）：office 工具说明和 op 校验都按它过滤，不写死名单。

worker `xlsx.capabilities` 上报 `{path_save, ops}`：按路径保存的依赖没注入时 `path_save=false`，
`ops` 只有旧路径认的几种；注入后列出注册表里的全部 op。这里只缓存问成功的结果；
没问到（宿主没起、worker 拉不起来、超时）就按保守值（XLSX_WHOLE_OP_KINDS）走。
保守值就是旧路径真实能用的集合，所以对话热路径从不等探测：只读缓存，没问到时在后台起一次探测
（同一时刻只有一个），失败后退避 XLSX_CAPS_RETRY_BACKOFF_SECONDS 再问。
sidecar 不认识的 kind（宿主比 sidecar 新）不放进来：说明和校验都给不出。
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from app.office_xlsx.constants import XLSX_CAPS_RETRY_BACKOFF_SECONDS, XLSX_OP_KINDS, XLSX_WHOLE_OP_KINDS

logger = logging.getLogger(__name__)

Fetch = Callable[[], Awaitable[Any]]


@dataclass(frozen=True)
class XlsxCapabilities:
    path_save: bool
    ops: frozenset[str]


XLSX_CAPS_FALLBACK = XlsxCapabilities(path_save=False, ops=XLSX_WHOLE_OP_KINDS)

_clock = time.monotonic  # 测试换这个，不碰全局 time.monotonic（事件循环也在用）
_cached: XlsxCapabilities | None = None
_retry_at = 0.0  # _clock()；失败后到这个时刻之前不再问
_probe: asyncio.Task[bool] | None = None


def parse_xlsx_capabilities(raw: Any) -> XlsxCapabilities:
    """校验宿主返回的形状；不对就抛 ValueError（按没问到处理）。"""
    if not isinstance(raw, dict):
        raise ValueError(f"xlsx capabilities must be an object, got {type(raw).__name__}")
    path_save, ops = raw.get("path_save"), raw.get("ops")
    if not isinstance(path_save, bool) or not isinstance(ops, list) or not all(isinstance(o, str) for o in ops):
        raise ValueError("xlsx capabilities must be {path_save: bool, ops: [str]}")
    return XlsxCapabilities(path_save=path_save, ops=frozenset(ops) & XLSX_OP_KINDS)


def current_xlsx_capabilities() -> XlsxCapabilities:
    """只读缓存，不发请求；没问到时是保守值。"""
    return _cached if _cached is not None else XLSX_CAPS_FALLBACK


def xlsx_capabilities_known() -> bool:
    return _cached is not None


def _should_ask() -> bool:
    return _cached is None and _clock() >= _retry_at


def _probe_running() -> bool:
    return _probe is not None and not _probe.done()


async def refresh_xlsx_capabilities(fetch: Fetch, timeout: float) -> bool:
    """问一次宿主；成功才写缓存，失败记退避。返回当前能力位是否因此变了。"""
    global _cached, _retry_at
    before = current_xlsx_capabilities()
    try:
        caps = parse_xlsx_capabilities(await asyncio.wait_for(fetch(), timeout))
    except Exception as exc:  # noqa: BLE001 — 问不到就按保守值，不影响本轮
        _retry_at = _clock() + XLSX_CAPS_RETRY_BACKOFF_SECONDS
        logger.info("xlsx capabilities unavailable, using fallback: %s", exc)
        return False
    _cached = caps
    return caps != before


def schedule_xlsx_capabilities_probe(fetch: Fetch, timeout: float) -> bool:
    """不阻塞：没问到、不在退避期、没有探测在跑时，在后台起一次探测。返回是否起了。"""
    global _probe
    if not _should_ask() or _probe_running():
        return False
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return False
    _probe = loop.create_task(refresh_xlsx_capabilities(fetch, timeout))
    return True


async def ensure_xlsx_capabilities(fetch: Fetch, timeout: float) -> None:
    """Agent 真要写 xlsx 时用：有探测在跑就等它，没问到且不在退避期就当场问一次。"""
    if _probe_running():
        await asyncio.shield(_probe)
    elif _should_ask():
        await refresh_xlsx_capabilities(fetch, timeout)


def reset_xlsx_capabilities() -> None:
    """测试用：清掉缓存、退避和在跑的探测，回到没问过的状态。"""
    global _cached, _retry_at, _probe
    if _probe_running():
        _probe.cancel()
    _cached, _retry_at, _probe = None, 0.0, None
