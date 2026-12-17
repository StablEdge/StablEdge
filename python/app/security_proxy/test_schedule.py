"""对话定时 proxy 方法：路由与宿主一致、请求体原样转发、业务拒绝不抛异常、非对象响应折成空对象。"""

from __future__ import annotations

import json
import unittest
from unittest.mock import patch

import httpx

from app.security_proxy import RustSecurityProxy
from app.security_proxy.client import gateway_headers

from .routes import (
    _ROUTE_SCHEDULE_CREATE,
    _ROUTE_SCHEDULE_DELETE,
    _ROUTE_SCHEDULE_LIST,
    _ROUTE_SCHEDULE_PREVIEW,
)


class ScheduleProxyTests(unittest.IsolatedAsyncioTestCase):
    def test_routes_match_the_host(self) -> None:
        self.assertEqual(_ROUTE_SCHEDULE_PREVIEW, "/secure/schedule/preview")
        self.assertEqual(_ROUTE_SCHEDULE_CREATE, "/secure/schedule/create")
        self.assertEqual(_ROUTE_SCHEDULE_LIST, "/secure/schedule/list")
        self.assertEqual(_ROUTE_SCHEDULE_DELETE, "/secure/schedule/delete")

    async def test_methods_post_payload_and_return_the_host_body(self) -> None:
        seen: list[tuple[str, dict]] = []
        not_found = {"ok": False, "error": {"code": "SCHEDULE_NOT_FOUND", "message": "x", "retryable": False}}
        replies = {
            _ROUTE_SCHEDULE_PREVIEW: {"ok": True, "preview": {"next_runs": []}},
            _ROUTE_SCHEDULE_CREATE: {"ok": True, "schedule": {"id": "s1"}},
            _ROUTE_SCHEDULE_LIST: {"ok": True, "items": []},
            _ROUTE_SCHEDULE_DELETE: not_found,
        }

        async def handler(request: httpx.Request) -> httpx.Response:
            self.assertEqual(request.headers["x-stabledge-plugin-token"], "test-token")
            seen.append((request.url.path, json.loads(request.content)))
            return httpx.Response(200, json=replies[request.url.path])

        def client() -> httpx.AsyncClient:
            return httpx.AsyncClient(transport=httpx.MockTransport(handler), headers=gateway_headers())

        proxy = RustSecurityProxy("http://127.0.0.1:12345")
        preview = {"from_thread_id": "t", "when": {"in_minutes": 5}}
        create = {"from_thread_id": "t", "title": "a", "prompt": "b", "when": {"daily": "09:00"}, "unattended": False}
        with (
            patch("app.security_proxy._loopback_client", side_effect=client),
            patch("app.security_proxy.config.plugin_broker_token", "test-token"),
        ):
            previewed = await proxy.schedule_preview(preview)
            created = await proxy.schedule_create(create)
            listed = await proxy.schedule_list({"from_thread_id": "t", "scope": "thread"})
            deleted = await proxy.schedule_delete({"from_thread_id": "t", "id": "other"})

        self.assertEqual(previewed, replies[_ROUTE_SCHEDULE_PREVIEW])
        self.assertEqual(created["schedule"]["id"], "s1")
        self.assertEqual(listed["items"], [])
        self.assertEqual(deleted, not_found)
        self.assertEqual(
            [path for path, _ in seen],
            [_ROUTE_SCHEDULE_PREVIEW, _ROUTE_SCHEDULE_CREATE, _ROUTE_SCHEDULE_LIST, _ROUTE_SCHEDULE_DELETE],
        )
        self.assertEqual(seen[0][1], preview)
        self.assertEqual(seen[1][1], create)

    async def test_non_object_body_becomes_empty_dict(self) -> None:
        async def handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, json=["unexpected"])

        def client() -> httpx.AsyncClient:
            return httpx.AsyncClient(transport=httpx.MockTransport(handler), headers=gateway_headers())

        proxy = RustSecurityProxy("http://127.0.0.1:12345")
        with (
            patch("app.security_proxy._loopback_client", side_effect=client),
            patch("app.security_proxy.config.plugin_broker_token", "test-token"),
        ):
            self.assertEqual(await proxy.schedule_list({"from_thread_id": "t"}), {})


if __name__ == "__main__":
    unittest.main()
