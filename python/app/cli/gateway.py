"""安全网关 ``/secure/cli/index`` 的客户端（纯 Python，不 import langchain / langgraph）。

请求体 ``{thread_id}``，返回 ``{tools: [{name, summary, secret_env_names, invocation, path?}]}``（宿主
``gateway_types.rs``；样本 ``src-tauri/tests/fixtures/cli_index_request_samples.json``）。
宿主返回里多出的未知字段忽略；缺 ``name`` 的条目丢弃。

宿主不可用（没有宿主端口、连接失败、超时、路由不存在、5xx）或返回体不认识时 :meth:`CliGateway.index`
返回 None——调用方据此本轮不出 ``<cli_index>``，绝不让这一轮失败。取数失败时沿用上次成功的结果。
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlparse

from app.cli.constants import (
    CLI_INDEX_CACHE_MAX_THREADS,
    CLI_INDEX_CACHE_TTL_SECONDS,
    CLI_INDEX_TIMEOUT_SECONDS,
    GATEWAY_DISABLED_PORT,
    INDEX_TOOLS_KEY,
    ROUTE_CLI_INDEX,
    TOOL_INVOCATION_KEY,
    TOOL_NAME_KEY,
    TOOL_PATH_KEY,
    TOOL_SECRET_ENV_NAMES_KEY,
    TOOL_SUMMARY_KEY,
)

logger = logging.getLogger(__name__)

PostJson = Callable[[str, dict[str, Any], float], Awaitable[Any]]

__all__ = ["CliGateway", "CliIndexTool", "cli_gateway", "index_request", "parse_index", "set_gateway_for_tests"]


@dataclass(frozen=True, slots=True)
class CliIndexTool:
    name: str
    summary: str = ""
    secret_env_names: tuple[str, ...] = ()
    #: 模型在 terminal 里调用它的写法；宿主没给时用名字。
    invocation: str = ""
    #: 登记的绝对路径；按名字调用不通、或参数含 cmd 特殊字符时改用它。npx 条目与没有路径的条目为空串。
    path: str = ""


def index_request(thread_id: str) -> dict[str, Any]:
    """发往 ``/secure/cli/index`` 的请求体（跨进程契约，与夹具 ``index`` 样本一致）。"""
    return {"thread_id": thread_id}


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _tool(item: Any) -> CliIndexTool | None:
    if not isinstance(item, dict):
        return None
    name = _text(item.get(TOOL_NAME_KEY))
    if not name:
        return None
    raw_names = item.get(TOOL_SECRET_ENV_NAMES_KEY)
    names = tuple(n for n in (_text(v) for v in raw_names) if n) if isinstance(raw_names, list) else ()
    return CliIndexTool(
        name=name,
        summary=_text(item.get(TOOL_SUMMARY_KEY)),
        secret_env_names=names,
        invocation=_text(item.get(TOOL_INVOCATION_KEY)) or name,
        path=_text(item.get(TOOL_PATH_KEY)),
    )


def parse_index(data: Any) -> list[CliIndexTool] | None:
    """宿主返回体 → 条目列表；返回体不认识时为 None（区别于「没有可用 CLI」的空列表）。"""
    if not isinstance(data, dict) or not isinstance(data.get(INDEX_TOOLS_KEY), list):
        return None
    return [tool for tool in (_tool(item) for item in data[INDEX_TOOLS_KEY]) if tool is not None]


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


class CliGateway:
    """``/secure/cli/index`` 的薄客户端；*post* 可注入假实现做单测。"""

    def __init__(self, base_url: str = "", post: PostJson | None = None) -> None:
        self._base_url = base_url.rstrip("/")
        self._post = post
        self._cache: dict[str, tuple[float, list[CliIndexTool] | None]] = {}

    @property
    def base_url(self) -> str:
        return self._base_url

    @property
    def available(self) -> bool:
        return self._post is not None or _host_configured(self._base_url)

    async def index(self, thread_id: str) -> list[CliIndexTool] | None:
        """可用 CLI（已启用且已安装或按需下载）；宿主不可用或取数失败且没有旧结果时为 None。"""
        if not self.available:
            return None
        cached = self._cache.get(thread_id)
        now = time.monotonic()
        if cached is not None and now - cached[0] < CLI_INDEX_CACHE_TTL_SECONDS:
            return _copy(cached[1])
        tools = await self._fetch(thread_id)
        if tools is None and cached is not None:
            tools = cached[1]
        if len(self._cache) >= CLI_INDEX_CACHE_MAX_THREADS:
            self._cache.clear()
        self._cache[thread_id] = (now, tools)
        return _copy(tools)

    async def _fetch(self, thread_id: str) -> list[CliIndexTool] | None:
        payload = index_request(thread_id)
        try:
            if self._post is not None:
                data = await self._post(ROUTE_CLI_INDEX, payload, CLI_INDEX_TIMEOUT_SECONDS)
            else:
                data = await _default_post(self._base_url, ROUTE_CLI_INDEX, payload, CLI_INDEX_TIMEOUT_SECONDS)
        except asyncio.CancelledError:
            raise
        except Exception as error:
            logger.debug("CLI index unavailable: %s", type(error).__name__)
            return None
        tools = parse_index(data)
        if tools is None:
            logger.warning("CLI index: unrecognised host response")
        return tools


def _copy(tools: list[CliIndexTool] | None) -> list[CliIndexTool] | None:
    return None if tools is None else list(tools)


_default_gateway: CliGateway | None = None
_gateway_override: CliGateway | None = None


def set_gateway_for_tests(gateway: CliGateway | None) -> None:
    """单测注入假网关；传 None 恢复默认。"""
    global _gateway_override
    _gateway_override = gateway


def cli_gateway() -> CliGateway:
    """当前使用的网关客户端：宿主地址在启动时注入，之后不变；单测可用 :func:`set_gateway_for_tests` 替换。"""
    if _gateway_override is not None:
        return _gateway_override
    from app.config import config

    global _default_gateway
    base_url = config.rust_security_url.rstrip("/")
    if _default_gateway is None or _default_gateway.base_url != base_url:
        _default_gateway = CliGateway(base_url)
    return _default_gateway
