from __future__ import annotations

import asyncio
import json
import unittest
from unittest.mock import patch

import httpx

from app.plugins.constants import PLUGIN_BROKER_HEADER
from app.security_proxy import (
    _SECURITY_GATEWAY_TRUST_ENV,
    RustSecurityProxy,
    _loopback_client,
    _raise_with_body,
    close_loopback_client,
)
from app.security_proxy.client import gateway_headers


class LoopbackClientTests(unittest.TestCase):
    """Regression: loopback calls to the Rust Security Gateway must bypass any
    system/environment proxy. httpx defaults trust_env=True, which lets a global
    proxy (Clash/VPN/AV) hijack the sidecar->host loopback request and return 502
    or fail to connect, silently breaking every tool call. The shared loopback
    client factory must keep env-proxy reading disabled."""

    def test_constant_disables_env_proxy(self) -> None:
        self.assertIs(_SECURITY_GATEWAY_TRUST_ENV, False)

    def test_loopback_client_has_trust_env_false(self) -> None:
        async def _check() -> None:
            client = _loopback_client()
            try:
                # httpx stores the flag on the client; with it False the client
                # will not read HTTP(S)_PROXY / ALL_PROXY / system proxy.
                self.assertIs(client._trust_env, False)
            finally:
                await client.aclose()

        asyncio.run(_check())

    def test_loopback_client_sends_gateway_token_on_every_request(self) -> None:
        """网关已是全路由 token 校验；共享 client 必须在创建时就带默认头，
        任何经它发出的请求（含 /health、file、shell）都不需要调用方自己加。"""

        async def _check() -> None:
            await close_loopback_client()
            with patch("app.config.config.plugin_broker_token", "gateway-token"):
                client = _loopback_client()
                try:
                    self.assertEqual(client.headers[PLUGIN_BROKER_HEADER], "gateway-token")
                    self.assertEqual(gateway_headers(), {PLUGIN_BROKER_HEADER: "gateway-token"})
                finally:
                    await close_loopback_client()

        asyncio.run(_check())

    def test_loopback_client_is_reused_until_explicit_shutdown(self) -> None:
        async def _check() -> None:
            first = _loopback_client()
            second = _loopback_client()
            self.assertIs(first, second)
            async with first:
                pass
            self.assertFalse(first.is_closed)

            await close_loopback_client()
            self.assertTrue(first.is_closed)
            replacement = _loopback_client()
            self.assertIsNot(replacement, first)
            await close_loopback_client()

        asyncio.run(_check())

    def test_http_error_preserves_workspace_quota_body(self) -> None:
        request = httpx.Request("POST", "http://127.0.0.1/plugin/workspace")
        response = httpx.Response(
            413,
            request=request,
            json={
                "code": "PLUGIN_WORKSPACE_KV_ITEM_TOO_LARGE",
                "message": "too large",
                "details": {"key": "poster-assets", "actualBytes": 70_000},
            },
        )
        with self.assertRaises(httpx.HTTPStatusError) as caught:
            _raise_with_body(response)
        self.assertIn("PLUGIN_WORKSPACE_KV_ITEM_TOO_LARGE", str(caught.exception))
        self.assertIn("poster-assets", str(caught.exception))


class MemoryProxyContractTests(unittest.IsolatedAsyncioTestCase):
    async def test_memory_routes_send_thread_and_sidecar_token(self) -> None:
        requests: list[tuple[str, dict]] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            self.assertEqual(request.headers["x-stabledge-plugin-token"], "test-token")
            payload = json.loads(request.content)
            requests.append((request.url.path, payload))
            if request.url.path.endswith("/read"):
                return httpx.Response(200, json={"content": "memory"})
            if request.url.path.endswith("/search"):
                return httpx.Response(200, json=[])
            if request.url.path.endswith("/get") or request.url.path.endswith("/update"):
                return httpx.Response(
                    200,
                    content=b"null",
                    headers={"content-type": "application/json"},
                )
            if request.url.path.endswith("/forget"):
                return httpx.Response(200, json=True)
            return httpx.Response(200, json={"success": True, "truncated": False})

        def client() -> httpx.AsyncClient:
            # 真实 `_loopback_client()` 在创建时就把网关 token 设为默认头；
            # 这里的替身沿用同一个 helper，锁住"头名 + 取值来源"这条链路。
            return httpx.AsyncClient(transport=httpx.MockTransport(handler), headers=gateway_headers())

        proxy = RustSecurityProxy("http://127.0.0.1:12345")
        approval = {
            "receipt_id": "r1",
            "decision_source": "user",
            "action": "append",
            "parent_thread_id": "thread-a",
            "tool_call_id": "c1",
            "params_sha256": "a" * 64,
            "issued_at_ms": 1,
            "policy_version": 1,
        }
        with (
            patch("app.security_proxy._loopback_client", side_effect=client),
            patch("app.security_proxy.config.plugin_broker_token", "test-token"),
        ):
            await proxy.memory_read("project", "thread-a")
            await proxy.memory_append("project", "note", "thread-a", approval=approval)
            await proxy.memory_search("project", "query", "thread-a")
            await proxy.memory_get("memory-a", "thread-a")
            await proxy.memory_update(
                "memory-a",
                "updated",
                "thread-a",
                2,
                approval=approval,
            )
            await proxy.memory_forget("memory-a", "thread-a", 3, approval)

        self.assertEqual(len(requests), 6)
        self.assertTrue(all(payload["thread_id"] == "thread-a" for _, payload in requests))
        writes = [payload for path, payload in requests if path.endswith(("/append", "/update", "/forget"))]
        self.assertTrue(all(payload["approval"] == approval for payload in writes))


class FileProxyContractTests(unittest.IsolatedAsyncioTestCase):
    async def test_file_range_and_bounded_list_forward_resource_limits(self) -> None:
        requests: list[tuple[str, dict]] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            payload = json.loads(request.content)
            requests.append((request.url.path, payload))
            if request.url.path.endswith("/read"):
                return httpx.Response(
                    200,
                    json={
                        "content": "line2",
                        "start_line": 1,
                        "returned_lines": 1,
                        "truncated": True,
                        "next_offset": 2,
                    },
                )
            return httpx.Response(
                200,
                json={
                    "entries": [{"path": "a.txt", "is_dir": False, "size": 1}],
                    "truncated": True,
                    "max_depth": 2,
                    "max_entries": 10,
                },
            )

        def client() -> httpx.AsyncClient:
            return httpx.AsyncClient(transport=httpx.MockTransport(handler))

        proxy = RustSecurityProxy("http://127.0.0.1:12345")
        with patch("app.security_proxy._loopback_client", side_effect=client):
            read_result = await proxy.file_read_range(
                "large.txt",
                thread_id="thread-a",
                offset=1,
                limit=1,
                max_bytes=40_000,
            )
            list_result = await proxy.file_list_bounded(
                ".",
                recursive=True,
                thread_id="thread-a",
                max_depth=2,
                max_entries=10,
            )

        self.assertEqual(read_result["content"], "line2")
        self.assertEqual(read_result["next_offset"], 2)
        self.assertTrue(list_result["truncated"])
        self.assertEqual(
            requests,
            [
                (
                    "/secure/file/read",
                    {
                        "path": "large.txt",
                        "thread_id": "thread-a",
                        "offset": 1,
                        "limit": 1,
                        "max_bytes": 40_000,
                    },
                ),
                (
                    "/secure/file/list",
                    {
                        "path": ".",
                        "recursive": True,
                        "thread_id": "thread-a",
                        "max_depth": 2,
                        "max_entries": 10,
                    },
                ),
            ],
        )


if __name__ == "__main__":
    unittest.main()
