"""跨进程契约：sidecar 发往 ``/secure/mcp/*`` 的请求体必须与夹具样本同形。

夹具 ``src-tauri/tests/fixtures/mcp_call_request_samples.json`` 同时被 Rust 测试反序列化成宿主 DTO
（``gateway_types.rs``）。这里走真实路径（``call_mcp`` / ``McpGateway`` 各方法）截获请求体，
归一化动态值后与样本比对：键集合、值类型、以及样本里固定的值。
"""

from __future__ import annotations

import asyncio
import json
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import patch

from app.agent.services import mcp_adapter
from app.agent.services.mcp_approval import ApprovalAnswer
from app.agent.services.mcp_call_payload import call_payload, unattended_block
from app.mcp.approval_choice import McpDecision
from app.mcp.constants import (
    DECISION_ONCE,
    ROUTE_MCP_CALL,
    ROUTE_MCP_CANCEL,
    ROUTE_MCP_DESCRIBE,
    ROUTE_MCP_INDEX,
    ROUTE_MCP_PROGRESS,
    ROUTE_MCP_SEARCH,
)
from app.mcp.gateway import McpGateway

DESKTOP_ROOT = Path(__file__).resolve().parents[4]
FIXTURE = DESKTOP_ROOT / "src-tauri" / "tests" / "fixtures" / "mcp_call_request_samples.json"
DYNAMIC_PLACEHOLDER = {"request_id": "<request_id>"}
MCP_NAME = "mcp__fs__read_file"
_ARGUMENTS = {"path": "a.txt"}
_OK = {"status": "ok", "content": [], "is_error": False, "truncated": False}
_APPROVAL = {"status": "approval_required", "approval": {"approval_id": "host-a1", "choices": ["once", "deny"]}}


def _samples(route_key: str) -> dict[str, dict[str, Any]]:
    data = json.loads(FIXTURE.read_text(encoding="utf-8"))
    return {sample["case"]: sample["body"] for sample in data[route_key]}


def _normalize(body: dict[str, Any]) -> dict[str, Any]:
    return {key: DYNAMIC_PLACEHOLDER.get(key, value) for key, value in body.items()}


def _shape(value: Any) -> Any:
    """键集合 + 值类型（列表取元素类型集合）；``bool`` 与 ``int`` 区分开。"""
    if isinstance(value, dict):
        return {key: _shape(item) for key, item in value.items()}
    if isinstance(value, list):
        return sorted({json.dumps(_shape(item), sort_keys=True) for item in value})
    return type(value).__name__


class _Host:
    def __init__(self, responses: dict[str, Any]) -> None:
        self.responses = responses
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def __call__(self, route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG002
        self.calls.append((route, json.loads(json.dumps(payload))))
        response = self.responses[route]
        return response.pop(0) if isinstance(response, list) else response

    def payloads(self, route: str) -> list[dict[str, Any]]:
        return [_normalize(payload) for called, payload in self.calls if called == route]


class _ContractCase(unittest.IsolatedAsyncioTestCase):
    def assert_matches(self, actual: dict[str, Any], expected: dict[str, Any]) -> None:
        self.assertEqual(_shape(actual), _shape(expected))
        self.assertEqual(actual, expected)


class CallContractTests(_ContractCase):
    def setUp(self) -> None:
        async def _quiet(*_args: Any, **_kwargs: Any) -> None:
            return None

        patcher = patch.object(mcp_adapter, "emit_custom_event", _quiet)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(mcp_adapter.set_gateway_for_tests, None)
        self.samples = _samples("call")

    def use_host(self, responses: dict[str, Any]) -> _Host:
        host = _Host(responses)
        mcp_adapter.set_gateway_for_tests(McpGateway(post=host))
        return host

    async def call(self, metadata: dict[str, Any]) -> str:
        full = {"thread_id": "t1", "tool_call_id": "c1", **metadata}
        return await mcp_adapter.call_mcp(MCP_NAME, dict(_ARGUMENTS), full, None)

    async def test_attended_call_has_no_unattended_key(self) -> None:
        host = self.use_host({ROUTE_MCP_CALL: dict(_OK)})
        await self.call({})
        [payload] = host.payloads(ROUTE_MCP_CALL)
        self.assert_matches(payload, self.samples["attended"])

    async def test_unattended_call_sends_the_host_struct(self) -> None:
        host = self.use_host({ROUTE_MCP_CALL: dict(_OK)})
        metadata = {"unattended": True, "unattended_profile": "full", "unattended_allowed_tools": ["mcp:fs/read_file"]}
        await self.call(metadata)
        [payload] = host.payloads(ROUTE_MCP_CALL)
        self.assert_matches(payload, self.samples["unattended"])

    async def test_approval_retry_carries_the_decision(self) -> None:
        host = self.use_host({ROUTE_MCP_CALL: [dict(_APPROVAL), dict(_OK)]})
        answer = ApprovalAnswer(McpDecision(DECISION_ONCE))
        with patch.object(mcp_adapter, "ask_mcp_approval", return_value=answer):
            await self.call({})
        first, retry = host.payloads(ROUTE_MCP_CALL)
        self.assert_matches(first, self.samples["attended"])
        self.assert_matches(retry, self.samples["approval_retry"])

    async def test_unattended_value_is_never_a_bool(self) -> None:
        """回归：曾发 ``"unattended": false``，宿主 ``Option<Unattended>`` 反序列化失败 → 每次 422。"""
        host = self.use_host({ROUTE_MCP_CALL: dict(_OK)})
        await self.call({"unattended": False})
        [payload] = host.payloads(ROUTE_MCP_CALL)
        self.assertNotIn("unattended", payload)


class UnattendedBlockTests(unittest.TestCase):
    def test_invalid_profile_falls_back_to_read_only(self) -> None:
        block = unattended_block({"unattended_profile": "root", "unattended_allowed_tools": ["mcp:fs/*"]})
        self.assertEqual(block, {"mode": "read-only", "allowlist": ["mcp:fs/*"]})

    def test_allowlist_keeps_only_valid_mcp_strings(self) -> None:
        allowed = ["mcp:fs/read_file", "mcp__fs__*", "text_file", "mcp:*", 3, None, "mcp:fs/re*d"]
        block = unattended_block({"unattended_profile": "workspace-write", "unattended_allowed_tools": allowed})
        self.assertEqual(block, {"mode": "workspace-write", "allowlist": ["mcp:fs/read_file", "mcp__fs__*"]})

    def test_missing_or_malformed_allowlist_is_empty(self) -> None:
        self.assertEqual(unattended_block({})["allowlist"], [])
        self.assertEqual(unattended_block({"unattended_allowed_tools": "mcp:fs/*"})["allowlist"], [])

    def test_self_reported_profile_equals_mode(self) -> None:
        payload = call_payload(
            tool_name=MCP_NAME,
            arguments={},
            thread_id="t1",
            turn_id="",
            call_id="c1",
            metadata={"unattended_profile": "bogus"},
            unattended=True,
            allow_match="server",
        )
        self.assertEqual(payload["unattended_profile"], payload["unattended"]["mode"])


class OtherRouteContractTests(_ContractCase):
    async def test_index_search_describe_progress_cancel(self) -> None:
        host = _Host(
            {
                ROUTE_MCP_INDEX: {"servers": []},
                ROUTE_MCP_SEARCH: {"items": []},
                ROUTE_MCP_DESCRIBE: {"tools": []},
                ROUTE_MCP_PROGRESS: {"running": True},
                ROUTE_MCP_CANCEL: {"cancelled": True},
            }
        )
        gateway = McpGateway(post=host)
        await gateway.index("t1")
        await gateway.search("t1", "read")
        await gateway.search("t1", "read", "fs")
        await gateway.describe("t1", [MCP_NAME])
        await gateway.progress("c1", 0)
        await gateway.cancel("c1", "r1", "t1")
        await asyncio.sleep(0)
        self.assert_matches(host.payloads(ROUTE_MCP_INDEX)[0], _samples("index")["index"])
        keyword, scoped = host.payloads(ROUTE_MCP_SEARCH)
        self.assert_matches(keyword, _samples("search")["keyword"])
        self.assert_matches(scoped, _samples("search")["server_prefix"])
        self.assert_matches(host.payloads(ROUTE_MCP_DESCRIBE)[0], _samples("describe")["select"])
        self.assert_matches(host.payloads(ROUTE_MCP_PROGRESS)[0], _samples("progress")["poll"])
        self.assert_matches(host.payloads(ROUTE_MCP_CANCEL)[0], _samples("cancel")["stop"])


if __name__ == "__main__":
    unittest.main()
