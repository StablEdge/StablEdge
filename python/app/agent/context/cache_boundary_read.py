"""轮次入口读取 Host 权威的 cache 边界状态。

缓存边界只影响缓存命中：Host 读不到（超时、传输错误、5xx、返回形状不对）时本轮按
「无边界」继续，而不是把整轮变成 500。
"""

from __future__ import annotations

import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any

import httpx

from app.security_proxy.constants import CACHE_BOUNDARY_READ_TIMEOUT_SECONDS
from app.security_proxy.routes import _ROUTE_CACHE_BOUNDARY_READ

from .cache_epoch_ledger import known_epoch

logger = logging.getLogger(__name__)

_EPOCH_KEY = "cache_epoch"
_SNAPSHOT_KEY = "cache_snapshot"
_PENDING_KEY = "cache_boundary_pending"
_MS_PER_SECOND = 1000


@dataclass(frozen=True, slots=True)
class HostCacheBoundary:
    """`state` 是 Host 原始响应（降级时为空），其余三项是解析好的 epoch / 快照 / 待消费边界。"""

    epoch: int
    snapshot: dict[str, Any] = field(default_factory=dict)
    pending: dict[str, Any] = field(default_factory=dict)
    state: dict[str, Any] = field(default_factory=dict)


def _parse_pending(raw: object) -> dict[str, Any]:
    if not isinstance(raw, str) or not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _as_epoch(value: Any) -> int:
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError, OverflowError):
        return 0


def parse_host_cache_boundary(state: dict[str, Any], fallback_epoch: int | None, floor: int = 0) -> HostCacheBoundary:
    """epoch 取 Host 值、前端镜像 *fallback_epoch* 与 *floor*（进程内已发给 DAB 的最大值）三者最大：

    任何一方落后都可能让新一轮从已被 DAB 登记过的旧 epoch 重新开始（cache_epoch 回退 → 409）。
    """
    epoch = max(1, _as_epoch(state.get(_EPOCH_KEY)), _as_epoch(fallback_epoch), _as_epoch(floor))
    snapshot = state.get(_SNAPSHOT_KEY)
    return HostCacheBoundary(
        epoch=epoch,
        snapshot=snapshot if isinstance(snapshot, dict) else {},
        pending=_parse_pending(state.get(_PENDING_KEY)),
        state=state,
    )


def _warn_degraded(thread_id: str, reason: str, started: float, status: int | None = None) -> None:
    # 只记类名、状态码与耗时：异常文本带着 Host 响应体，响应里有快照指纹。
    logger.warning(
        "Cache boundary read degraded to no boundary thread=%s route=%s error=%s status=%s elapsed_ms=%d timeout_s=%s",
        thread_id,
        _ROUTE_CACHE_BOUNDARY_READ,
        reason,
        status,
        int((time.monotonic() - started) * _MS_PER_SECOND),
        CACHE_BOUNDARY_READ_TIMEOUT_SECONDS,
    )


async def read_host_cache_boundary(proxy: Any, thread_id: str, fallback_epoch: int | None) -> HostCacheBoundary:
    """读 Host 上的边界状态；读不到时 epoch 回落到 *fallback_epoch*（前端镜像值），快照与待消费边界为空。

    不采用进程内的上次快照：另一个窗口或撤回可能已经推进了 Host，旧快照会让本轮误判前缀未变；
    无边界最多多切一次缓存，提交时 Host 的 CAS 仍会把关。但 epoch 只增不减：本进程发给 DAB 的最大值
    （``cache_epoch_ledger``）始终当下限，Host 因提交降级落后时不会把新一轮带回旧 epoch。
    """
    floor = known_epoch(thread_id)
    started = time.monotonic()
    try:
        state = await proxy.read_cache_boundary(thread_id)
    except httpx.HTTPStatusError as error:
        _warn_degraded(thread_id, type(error).__name__, started, error.response.status_code)
        return parse_host_cache_boundary({}, fallback_epoch, floor)
    except (httpx.TransportError, ValueError) as error:
        # ValueError：Host 回了非 JSON 的响应体。
        _warn_degraded(thread_id, type(error).__name__, started)
        return parse_host_cache_boundary({}, fallback_epoch, floor)
    if not isinstance(state, dict):
        _warn_degraded(thread_id, type(state).__name__, started)
        return parse_host_cache_boundary({}, fallback_epoch, floor)
    return parse_host_cache_boundary(state, fallback_epoch, floor)
