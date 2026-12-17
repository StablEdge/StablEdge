"""索引缓存按宿主 ``catalog_version`` 失效（W2 即时生效）；旧宿主没有该字段时退回 TTL。

夹具 ``src-tauri/tests/fixtures/mcp_index_response_samples.json`` 同时被 Rust 契约测试
（``gateway_index_contract_tests.rs``）用来断言宿主序列化出的形状。
"""

from __future__ import annotations

import json
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

from app.mcp.constants import MCP_INDEX_CACHE_TTL_SECONDS, MCP_INDEX_REVALIDATE_SECONDS, ROUTE_MCP_INDEX
from app.mcp.gateway import McpGateway, catalog_version_of

DESKTOP_ROOT = Path(__file__).resolve().parents[3]
FIXTURE = DESKTOP_ROOT / "src-tauri" / "tests" / "fixtures" / "mcp_index_response_samples.json"
_CLOCK = "app.mcp.gateway.time.monotonic"
_FS = {"name": "fs", "description": "files"}
_WEB = {"name": "web", "description": "browse"}


def _samples(group: str) -> list[dict[str, Any]]:
    data = json.loads(FIXTURE.read_text(encoding="utf-8"))
    return list(data[group])


class _Host:
    """按顺序返回 index 响应体；记下被调用次数。"""

    def __init__(self, *bodies: Any) -> None:
        self.bodies = list(bodies)
        self.calls = 0

    async def __call__(self, route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG002
        assert route == ROUTE_MCP_INDEX
        self.calls += 1
        return self.bodies[min(self.calls, len(self.bodies)) - 1]


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class CatalogVersionInvalidationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.clock = _Clock()
        patcher = mock.patch(_CLOCK, self.clock)
        patcher.start()
        self.addCleanup(patcher.stop)

    async def test_within_revalidate_interval_the_cache_is_used(self) -> None:
        host = _Host({"servers": [_FS], "catalog_version": 1}, {"servers": [_WEB], "catalog_version": 2})
        gateway = McpGateway(post=host)
        self.assertEqual(await gateway.index("t1"), [_FS])
        self.clock.now += MCP_INDEX_REVALIDATE_SECONDS / 2
        self.assertEqual(await gateway.index("t1"), [_FS])
        self.assertEqual(host.calls, 1)

    async def test_version_change_invalidates_without_waiting_for_the_ttl(self) -> None:
        host = _Host({"servers": [_FS], "catalog_version": 1}, {"servers": [_WEB], "catalog_version": 2})
        gateway = McpGateway(post=host)
        await gateway.index("t1")
        self.clock.now += MCP_INDEX_REVALIDATE_SECONDS
        self.assertLess(MCP_INDEX_REVALIDATE_SECONDS, MCP_INDEX_CACHE_TTL_SECONDS)
        self.assertEqual(await gateway.index("t1"), [_WEB])
        self.assertEqual(host.calls, 2)

    async def test_same_version_keeps_the_cached_servers(self) -> None:
        host = _Host({"servers": [_FS], "catalog_version": 3}, {"servers": [_FS], "catalog_version": 3})
        gateway = McpGateway(post=host)
        first = await gateway.index("t1")
        self.clock.now += MCP_INDEX_REVALIDATE_SECONDS
        self.assertEqual(await gateway.index("t1"), first)
        self.assertEqual(host.calls, 2)

    async def test_missing_version_falls_back_to_the_ttl(self) -> None:
        host = _Host({"servers": [_FS]}, {"servers": [_WEB]})
        gateway = McpGateway(post=host)
        await gateway.index("t1")
        self.clock.now += MCP_INDEX_REVALIDATE_SECONDS
        self.assertEqual(await gateway.index("t1"), [_FS])
        self.assertEqual(host.calls, 1)
        self.clock.now += MCP_INDEX_CACHE_TTL_SECONDS
        self.assertEqual(await gateway.index("t1"), [_WEB])
        self.assertEqual(host.calls, 2)

    async def test_invalid_version_falls_back_to_the_ttl(self) -> None:
        for sample in _samples("invalid_catalog_version"):
            with self.subTest(case=sample["case"]):
                host = _Host({**sample["body"], "servers": [_FS]}, {"servers": [_WEB], "catalog_version": 9})
                gateway = McpGateway(post=host)
                await gateway.index("t1")
                self.clock.now += MCP_INDEX_REVALIDATE_SECONDS
                self.assertEqual(await gateway.index("t1"), [_FS])
                self.assertEqual(host.calls, 1)

    async def test_failed_revalidation_keeps_the_last_good_index_and_version(self) -> None:
        host = _Host(
            {"servers": [_FS], "catalog_version": 1}, {"nope": True}, {"servers": [_WEB], "catalog_version": 2}
        )
        gateway = McpGateway(post=host)
        await gateway.index("t1")
        self.clock.now += MCP_INDEX_REVALIDATE_SECONDS
        self.assertEqual(await gateway.index("t1"), [_FS])
        self.clock.now += MCP_INDEX_REVALIDATE_SECONDS
        self.assertEqual(await gateway.index("t1"), [_WEB])


class FixtureContractTests(unittest.IsolatedAsyncioTestCase):
    async def test_valid_samples_parse(self) -> None:
        for sample in _samples("valid"):
            body = sample["body"]
            with self.subTest(case=sample["case"]):
                gateway = McpGateway(post=_Host(body))
                self.assertEqual(await gateway.index("t1"), body["servers"])
                self.assertEqual(catalog_version_of(body), body.get("catalog_version"))
                status = await McpGateway(post=_Host(body)).refresh_index_status("t1", 1.0)
                self.assertEqual(status, (body["servers"], body.get("unavailable", [])))

    def test_invalid_versions_are_treated_as_absent(self) -> None:
        for sample in _samples("invalid_catalog_version"):
            with self.subTest(case=sample["case"]):
                self.assertIsNone(catalog_version_of(sample["body"]))


if __name__ == "__main__":
    unittest.main()
