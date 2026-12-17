"""共享云端连接池：同循环同超时复用、退出不关闭、cookie 不跨请求残留。"""

from __future__ import annotations

import httpx
import pytest
import pytest_asyncio

from app.llm import cloud_http


@pytest_asyncio.fixture(autouse=True)
async def _reset_pool():
    await cloud_http.close_cloud_clients()
    yield
    await cloud_http.close_cloud_clients()


@pytest.mark.asyncio
async def test_same_timeout_reuses_open_client() -> None:
    async with cloud_http.cloud_client(timeout=10) as first:
        pass
    async with cloud_http.cloud_client(timeout=10) as second:
        pass
    assert first is second
    assert not first.is_closed


@pytest.mark.asyncio
async def test_distinct_timeouts_get_distinct_clients() -> None:
    async with cloud_http.cloud_client(timeout=10) as short:
        pass
    async with cloud_http.cloud_client(timeout=httpx.Timeout(60, connect=5)) as long:
        pass
    assert short is not long


@pytest.mark.asyncio
async def test_response_cookies_do_not_leak_into_next_request() -> None:
    async with cloud_http.cloud_client(timeout=10) as client:
        client.cookies.set("session", "abc")
    assert not client.cookies


@pytest.mark.asyncio
async def test_close_releases_pool() -> None:
    async with cloud_http.cloud_client(timeout=10) as client:
        pass
    await cloud_http.close_cloud_clients()
    assert client.is_closed
    async with cloud_http.cloud_client(timeout=10) as fresh:
        pass
    assert fresh is not client
