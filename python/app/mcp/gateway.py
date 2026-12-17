"""安全网关 ``/secure/mcp/*`` 的客户端（纯 Python，不 import langchain / langgraph）。

宿主不可用（没有宿主端口、连接失败、超时、路由不存在、5xx）时：索引与检索返回空，
调用返回 ``LOCAL_MCP_DISABLED``——没有 MCP 时 Agent 的行为与接入前完全一致。
其余 4xx（没有结构化错误体，如请求体与宿主结构不符的 422）归 ``LOCAL_MCP_PROTOCOL_ERROR``，
分类与日志摘要见 ``app.mcp.gateway_errors``。

载荷字段见 ``docs/mode/本地MCP接入-完整设计.md`` §12.4，字段名按网关契约（各方法 docstring）；
宿主返回里多出的未知字段一律忽略。
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from collections.abc import Awaitable, Callable, Mapping
from typing import Any
from urllib.parse import urlparse

from app.mcp.call_result import McpCallResult, call_error, parse_call_result
from app.mcp.constants import (
    GATEWAY_DISABLED_PORT,
    MCP_CALL_TIMEOUT_SECONDS,
    MCP_CANCEL_TIMEOUT_SECONDS,
    MCP_DESCRIBE_TIMEOUT_SECONDS,
    MCP_INDEX_CACHE_MAX_THREADS,
    MCP_INDEX_CACHE_TTL_SECONDS,
    MCP_INDEX_CATALOG_VERSION_KEY,
    MCP_INDEX_REVALIDATE_SECONDS,
    MCP_INDEX_TIMEOUT_SECONDS,
    MCP_INDEX_UNAVAILABLE_KEY,
    MCP_PROGRESS_TIMEOUT_SECONDS,
    MCP_SEARCH_TIMEOUT_SECONDS,
    ROUTE_MCP_CALL,
    ROUTE_MCP_CANCEL,
    ROUTE_MCP_DESCRIBE,
    ROUTE_MCP_INDEX,
    ROUTE_MCP_PROGRESS,
    ROUTE_MCP_SEARCH,
)
from app.mcp.errors import LOCAL_MCP_CANCELLED
from app.mcp.gateway_errors import (
    GatewayUnavailable,
    call_failure,
    is_unavailable,
    structured_error_body,
    unavailable_failure,
)
from app.mcp.progress import McpProgress, parse_progress

logger = logging.getLogger(__name__)

PostJson = Callable[[str, dict[str, Any], float], Awaitable[Any]]
#: 一次索引取数：(服务器列表, 目录版本号, 没进索引的服务器运行态)。
_Fetched = tuple[list[dict[str, Any]], int | None, list[dict[str, Any]]]

__all__ = ["GatewayUnavailable", "McpCallResult", "McpGateway", "default_gateway", "parse_call_result"]

#: 取消请求是「发出去就不管」的后台任务；留引用免得被垃圾回收提前打断。
_background: set[asyncio.Task[Any]] = set()


async def _default_post(base_url: str, route: str, payload: dict[str, Any], timeout: float) -> Any:
    from app.security_proxy.compat import loopback_client
    from app.security_proxy.errors import _raise_with_body

    async with loopback_client() as client:
        resp = await client.post(f"{base_url}{route}", json=payload, timeout=timeout)
        _raise_with_body(resp)
        return resp.json()


def _host_configured(base_url: str) -> bool:
    try:
        port = urlparse(base_url).port
    except ValueError:
        return False
    return bool(base_url) and port not in (None, GATEWAY_DISABLED_PORT)


class McpGateway:
    """``/secure/mcp/*`` 的薄客户端；*post* 可注入假实现做单测。"""

    def __init__(self, base_url: str = "", post: PostJson | None = None) -> None:
        self._base_url = base_url.rstrip("/")
        self._post = post
        #: thread_id → (取数时刻, 服务器列表, 宿主目录版本号；旧宿主为 None)。
        self._index_cache: dict[str, tuple[float, list[dict[str, Any]] | None, int | None]] = {}

    @property
    def base_url(self) -> str:
        return self._base_url

    @property
    def available(self) -> bool:
        return self._post is not None or _host_configured(self._base_url)

    async def _request(self, route: str, payload: dict[str, Any], timeout: float) -> Any:
        if not self.available:
            raise GatewayUnavailable(route)
        try:
            if self._post is not None:
                return await self._post(route, payload, timeout)
            return await _default_post(self._base_url, route, payload, timeout)
        except asyncio.CancelledError:
            raise
        except GatewayUnavailable:
            raise
        except Exception as error:
            if (body := structured_error_body(error)) is not None:
                return body
            if is_unavailable(error):
                logger.debug("MCP gateway unavailable route=%s: %s", route, type(error).__name__)
                raise GatewayUnavailable(route) from error
            raise

    async def index(self, thread_id: str) -> list[dict[str, Any]] | None:
        """可用服务器列表 ``{servers: [{name, description, scope?, title?}]}``。

        宿主不可用或取数失败时返回 None（调用方据此保持模型已看到的内容不变），
        宿主明确说没有可用服务器时返回空列表。宿主带 ``catalog_version`` 时缓存只保留复核间隔，
        过了就重取比对：版本号变了即失效；没有或不合法时按旧宿主走 TTL。
        """
        cached = self._index_cache.get(thread_id)
        now = time.monotonic()
        if cached is not None:
            ttl = MCP_INDEX_CACHE_TTL_SECONDS if cached[2] is None else MCP_INDEX_REVALIDATE_SECONDS
            if now - cached[0] < ttl:
                return _copy(cached[1])
        fetched = await self._fetch_index(thread_id)
        servers, version = fetched[:2] if fetched is not None else (None, None)
        if servers is None and cached is not None:
            # 取数失败时沿用上次成功的结果，免得宿主抖一下就让模型看到「服务器全没了」。
            servers, version = cached[1], cached[2]
        self._store_index(thread_id, now, servers, version)
        return _copy(servers)

    async def refresh_index(self, thread_id: str, timeout: float) -> list[dict[str, Any]] | None:
        """不看缓存、按 *timeout* 直接向宿主取一次索引；取到就写回缓存（之后的 :meth:`index` 读到它）。

        取数失败返回 None，缓存原样不动。没有锁：缓存是普通字典，写回是同步的一步，
        等待宿主期间不挡其他对话的 :meth:`index`。
        """
        fetched = await self.refresh_index_status(thread_id, timeout)
        return None if fetched is None else fetched[0]

    async def refresh_index_status(
        self, thread_id: str, timeout: float
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]]] | None:
        """同 :meth:`refresh_index`，另带宿主 ``unavailable``（在目录里却没进索引的服务器的运行态）。"""
        fetched = await self._fetch_index(thread_id, timeout)
        if fetched is None:
            return None
        servers, version, unavailable = fetched
        self._store_index(thread_id, time.monotonic(), servers, version)
        return _copy(servers) or [], unavailable

    def _store_index(
        self, thread_id: str, fetched_at: float, servers: list[dict[str, Any]] | None, version: int | None
    ) -> None:
        if len(self._index_cache) >= MCP_INDEX_CACHE_MAX_THREADS:
            self._index_cache.clear()
        self._index_cache[thread_id] = (fetched_at, servers, version)

    async def _fetch_index(self, thread_id: str, timeout: float = MCP_INDEX_TIMEOUT_SECONDS) -> _Fetched | None:
        try:
            data = await self._request(ROUTE_MCP_INDEX, {"thread_id": thread_id}, timeout)
        except GatewayUnavailable:
            return None
        except Exception:
            logger.warning("MCP index failed", exc_info=True)
            return None
        if not isinstance(data, dict) or not isinstance(data.get("servers"), list):
            return None
        return _dict_items(data, "servers"), catalog_version_of(data), _dict_items(data, MCP_INDEX_UNAVAILABLE_KEY)

    async def search(self, thread_id: str, query: str, server: str = "") -> list[dict[str, Any]]:
        """检索 ``{items: [{name, kind, server, scope, summary, annotations, annotations_self_reported,
        title?, instructions?}]}``。"""
        payload: dict[str, Any] = {"thread_id": thread_id, "query": query}
        if server:
            payload["server"] = server
        return await self._items(ROUTE_MCP_SEARCH, payload, MCP_SEARCH_TIMEOUT_SECONDS, "items")

    async def describe(self, thread_id: str, names: list[str]) -> list[dict[str, Any]]:
        """完整定义 ``{tools: [{name, server, scope, title, description, input_schema, annotations}]}``。"""
        payload = {"thread_id": thread_id, "names": names}
        return await self._items(ROUTE_MCP_DESCRIBE, payload, MCP_DESCRIBE_TIMEOUT_SECONDS, "tools")

    async def _items(self, route: str, payload: dict[str, Any], timeout: float, key: str) -> list[dict[str, Any]]:
        try:
            return _dict_items(await self._request(route, payload, timeout), key)
        except GatewayUnavailable:
            return []
        except Exception:
            logger.warning("MCP %s failed", route, exc_info=True)
            return []

    async def call(self, payload: Mapping[str, Any]) -> McpCallResult:
        """调用工具。*payload* 至少含 name / arguments / thread_id / call_id；``request_id`` 缺省时生成。

        宿主按 ``call_id`` 定位调用：同一次调用（含审批后的重试）``call_id`` 不变，``request_id`` 每次新换。
        调用中被取消（用户停止对话）时向宿主发 ``/secure/mcp/cancel``（后台发出、不等待）后照常上抛。
        """
        body = dict(payload)
        body.setdefault("request_id", uuid.uuid4().hex)
        try:
            data = await self._request(ROUTE_MCP_CALL, body, MCP_CALL_TIMEOUT_SECONDS)
        except asyncio.CancelledError:
            self.cancel_in_background(
                str(body.get("call_id") or ""), str(body["request_id"]), str(body.get("thread_id") or "")
            )
            raise
        except GatewayUnavailable as unavailable:
            return call_error(*unavailable_failure(unavailable))
        except Exception as error:
            return call_error(*call_failure(error))
        return parse_call_result(data)

    async def cancel(self, call_id: str, request_id: str = "", thread_id: str = "") -> None:
        """取消 ``{call_id, request_id?, thread_id?, reason}``；宿主按 call_id 定位。"""
        payload: dict[str, Any] = {"call_id": call_id, "reason": LOCAL_MCP_CANCELLED}
        if request_id:
            payload["request_id"] = request_id
        if thread_id:
            payload["thread_id"] = thread_id
        try:
            await self._request(ROUTE_MCP_CANCEL, payload, MCP_CANCEL_TIMEOUT_SECONDS)
        except Exception:
            logger.debug("MCP cancel failed call_id=%s", call_id, exc_info=True)

    async def progress(self, call_id: str, after_seq: int = 0) -> McpProgress | None:
        """``{call_id, after_seq}`` → ``{update?: {seq, progress, total?, message?}, running}``。

        没有更新的进度、宿主不可用或返回无法解析时为 None（进度只是展示，从不影响调用）。
        """
        payload = {"call_id": call_id, "after_seq": after_seq}
        try:
            data = await self._request(ROUTE_MCP_PROGRESS, payload, MCP_PROGRESS_TIMEOUT_SECONDS)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.debug("MCP progress poll failed call_id=%s", call_id, exc_info=True)
            return None
        return parse_progress(data, after_seq)

    def cancel_in_background(self, call_id: str, request_id: str = "", thread_id: str = "") -> None:
        if not call_id:
            logger.debug("MCP cancel skipped: no call_id (request_id=%s)", request_id)
            return
        try:
            task = asyncio.get_running_loop().create_task(self.cancel(call_id, request_id, thread_id))
        except RuntimeError:
            return
        _background.add(task)
        task.add_done_callback(_background.discard)


_default_gateway: McpGateway | None = None


def default_gateway() -> McpGateway:
    """按当前宿主地址取进程内共用的网关客户端（宿主地址在启动时注入，之后不变）。"""
    from app.config import config

    global _default_gateway
    base_url = config.rust_security_url.rstrip("/")
    if _default_gateway is None or _default_gateway.base_url != base_url:
        _default_gateway = McpGateway(base_url)
    return _default_gateway


def _copy(servers: list[dict[str, Any]] | None) -> list[dict[str, Any]] | None:
    return None if servers is None else [dict(server) for server in servers]


def catalog_version_of(data: Mapping[str, Any]) -> int | None:
    """宿主目录版本号：只接受非负整数（布尔不算），其余视为没有。"""
    value = data.get(MCP_INDEX_CATALOG_VERSION_KEY)
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def _dict_items(data: Any, key: str) -> list[dict[str, Any]]:
    items = data.get(key) if isinstance(data, dict) else None
    return [dict(item) for item in items if isinstance(item, dict)] if isinstance(items, list) else []
