from __future__ import annotations

import httpx

from app.config import config
from app.plugins.constants import PLUGIN_BROKER_HEADER

# Loopback calls must never inherit system/environment proxy settings.
_SECURITY_GATEWAY_TRUST_ENV = False


def gateway_headers() -> dict[str, str]:
    """Security Gateway 全路由都要求的运行期 token 头。

    宿主 spawn sidecar 时经 ``AGENT_PLUGIN_BROKER_TOKEN`` 注入，进程内不变。
    共享 loopback client 在创建时把它设为默认头，所有经 :func:`_loopback_client`
    发出的请求（含 ``/health``）自动携带；调用方不得再按路由决定带不带。
    """
    return {PLUGIN_BROKER_HEADER: config.plugin_broker_token}


class _ReusableLoopbackClient(httpx.AsyncClient):
    """Process-wide client whose legacy ``async with`` callers do not close it."""

    async def __aenter__(self) -> _ReusableLoopbackClient:
        return self

    async def __aexit__(self, exc_type, exc_value, traceback) -> None:
        return None


_loopback_client_instance: _ReusableLoopbackClient | None = None


def _loopback_client() -> httpx.AsyncClient:
    global _loopback_client_instance
    if _loopback_client_instance is None or _loopback_client_instance.is_closed:
        _loopback_client_instance = _ReusableLoopbackClient(
            trust_env=_SECURITY_GATEWAY_TRUST_ENV,
            headers=gateway_headers(),
            limits=httpx.Limits(max_connections=100, max_keepalive_connections=20, keepalive_expiry=30.0),
        )
    return _loopback_client_instance


async def close_loopback_client() -> None:
    """Close and detach the shared Security Gateway connection pool."""
    global _loopback_client_instance
    client = _loopback_client_instance
    _loopback_client_instance = None
    if client is not None and not client.is_closed:
        await client.aclose()
