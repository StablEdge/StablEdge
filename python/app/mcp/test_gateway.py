"""安全网关客户端：降级、缓存、取消与结果解析（假 post，不连宿主）。"""

from __future__ import annotations

import asyncio
import unittest
from typing import Any

import httpx

from app.mcp.constants import (
    CALL_STATUS_APPROVAL_REQUIRED,
    CALL_STATUS_ERROR,
    CALL_STATUS_OK,
    ROUTE_MCP_CALL,
    ROUTE_MCP_CANCEL,
    ROUTE_MCP_DESCRIBE,
    ROUTE_MCP_INDEX,
    ROUTE_MCP_SEARCH,
)
from app.mcp.errors import LOCAL_MCP_CANCELLED, LOCAL_MCP_DISABLED, LOCAL_MCP_PROTOCOL_ERROR, LOCAL_MCP_TOOL_NOT_FOUND
from app.mcp.gateway import McpGateway, parse_call_result
from app.mcp.gateway_errors import (
    REJECTED_MESSAGE,
    SERVER_ERROR_MESSAGE,
    TIMEOUT_MESSAGE,
    UNAVAILABLE_MESSAGE,
    UNPARSEABLE_MESSAGE,
    body_summary,
)

_CALL = {"name": "mcp__a__b", "thread_id": "t1", "call_id": "c1"}


class _FakeHost:
    def __init__(self, responses: dict[str, Any]) -> None:
        self.responses = responses
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def __call__(self, route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG002
        self.calls.append((route, payload))
        response = self.responses.get(route)
        if isinstance(response, BaseException):
            raise response
        if callable(response):
            return await response(payload)
        return response


def _status_error(status: int, body: Any = None) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", "http://127.0.0.1:1/x")
    response = httpx.Response(status, json=body, request=request) if body is not None else httpx.Response(status)
    return httpx.HTTPStatusError("x", request=request, response=response)


class AvailabilityTests(unittest.IsolatedAsyncioTestCase):
    async def test_port_zero_means_no_host_and_nothing_is_sent(self) -> None:
        gateway = McpGateway("http://127.0.0.1:0")
        self.assertFalse(gateway.available)
        self.assertIsNone(await gateway.index("t1"))
        self.assertEqual(await gateway.search("t1", "x"), [])
        result = await gateway.call({"name": "mcp__a__b", "arguments": {}, "thread_id": "t1"})
        self.assertEqual((result.status, result.code), (CALL_STATUS_ERROR, LOCAL_MCP_DISABLED))

    def test_real_port_is_available(self) -> None:
        self.assertTrue(McpGateway("http://127.0.0.1:4567").available)
        self.assertFalse(McpGateway("").available)

    async def test_missing_route_and_transport_errors_degrade(self) -> None:
        for error in (_status_error(404), _status_error(503), httpx.ConnectError("refused")):
            host = _FakeHost({ROUTE_MCP_SEARCH: error, ROUTE_MCP_CALL: error})
            gateway = McpGateway(post=host)
            self.assertEqual(await gateway.search("t1", "x"), [])
            result = await gateway.call({"name": "mcp__a__b", "thread_id": "t1"})
            self.assertEqual(result.code, LOCAL_MCP_DISABLED)

    async def test_structured_error_body_is_a_business_error(self) -> None:
        body = {"status": "error", "error_code": LOCAL_MCP_TOOL_NOT_FOUND, "message": "gone"}
        gateway = McpGateway(post=_FakeHost({ROUTE_MCP_CALL: _status_error(404, body)}))
        result = await gateway.call({"name": "mcp__a__b", "thread_id": "t1"})
        self.assertEqual((result.code, result.message), (LOCAL_MCP_TOOL_NOT_FOUND, "gone"))


class UnknownFieldTests(unittest.IsolatedAsyncioTestCase):
    async def test_index_and_search_tolerate_extra_fields(self) -> None:
        server = {"name": "fs", "description": "文件", "health": "ok", "tools_count": 3}
        item = {"name": "mcp__fs__read", "server": "fs", "summary": "读", "rank": 0.9, "x": None}
        host = _FakeHost(
            {
                ROUTE_MCP_INDEX: {"servers": [server], "generation": 7},
                ROUTE_MCP_SEARCH: {"items": [item], "next_cursor": "z"},
            }
        )
        gateway = McpGateway(post=host)
        self.assertEqual(await gateway.index("t1"), [server])
        self.assertEqual(await gateway.search("t1", "读"), [item])


class IndexCacheTests(unittest.IsolatedAsyncioTestCase):
    async def test_index_is_cached_per_thread(self) -> None:
        host = _FakeHost({ROUTE_MCP_INDEX: {"servers": [{"name": "fs"}]}})
        gateway = McpGateway(post=host)
        self.assertEqual(await gateway.index("t1"), [{"name": "fs"}])
        self.assertEqual(await gateway.index("t1"), [{"name": "fs"}])
        self.assertEqual(len(host.calls), 1)

    async def test_failed_refresh_keeps_the_last_good_index(self) -> None:
        host = _FakeHost({ROUTE_MCP_INDEX: {"servers": [{"name": "fs"}]}})
        gateway = McpGateway(post=host)
        await gateway.index("t1")
        gateway._index_cache["t1"] = (-1e9, *gateway._index_cache["t1"][1:])  # 过期
        host.responses[ROUTE_MCP_INDEX] = httpx.ConnectError("down")
        self.assertEqual(await gateway.index("t1"), [{"name": "fs"}])

    async def test_explicit_empty_list_differs_from_unknown(self) -> None:
        gateway = McpGateway(post=_FakeHost({ROUTE_MCP_INDEX: {"servers": []}}))
        self.assertEqual(await gateway.index("t1"), [])
        broken = McpGateway(post=_FakeHost({ROUTE_MCP_INDEX: {"nope": 1}}))
        self.assertIsNone(await broken.index("t1"))


class CallTests(unittest.IsolatedAsyncioTestCase):
    async def test_search_and_describe_read_contract_keys(self) -> None:
        item = {"name": "mcp__fs__read", "kind": "mcp", "server": "fs", "scope": "user", "summary": "读"}
        host = _FakeHost({ROUTE_MCP_SEARCH: {"items": [item, "junk"]}, ROUTE_MCP_DESCRIBE: {"tools": [item]}})
        gateway = McpGateway(post=host)
        self.assertEqual(await gateway.search("t1", "读", "fs"), [item])
        self.assertEqual(host.calls[0][1], {"thread_id": "t1", "query": "读", "server": "fs"})
        self.assertEqual(await gateway.describe("t1", ["mcp__fs__read"]), [item])
        legacy = McpGateway(post=_FakeHost({ROUTE_MCP_SEARCH: {"results": [item]}}))
        self.assertEqual(await legacy.search("t1", "读"), [])

    async def test_request_id_is_added(self) -> None:
        host = _FakeHost({ROUTE_MCP_CALL: {"status": CALL_STATUS_OK, "content": []}})
        await McpGateway(post=host).call({"name": "mcp__a__b", "thread_id": "t1"})
        self.assertTrue(host.calls[0][1]["request_id"])

    async def test_cancelled_call_sends_cancel_to_the_host(self) -> None:
        started = asyncio.Event()

        async def _hang(payload: dict[str, Any]) -> Any:  # noqa: ARG001
            started.set()
            await asyncio.sleep(30)

        host = _FakeHost({ROUTE_MCP_CALL: _hang, ROUTE_MCP_CANCEL: {"ok": True}})
        gateway = McpGateway(post=host)
        payload = {"name": "mcp__a__b", "thread_id": "t1", "call_id": "c1", "request_id": "r1"}
        task = asyncio.create_task(gateway.call(payload))
        await started.wait()
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        for _ in range(5):
            await asyncio.sleep(0)
        cancel = [payload for route, payload in host.calls if route == ROUTE_MCP_CANCEL]
        self.assertEqual(
            cancel, [{"call_id": "c1", "request_id": "r1", "thread_id": "t1", "reason": LOCAL_MCP_CANCELLED}]
        )

    async def test_cancel_payload_requires_call_id(self) -> None:
        host = _FakeHost({ROUTE_MCP_CANCEL: {"ok": True}})
        gateway = McpGateway(post=host)
        await gateway.cancel("c1")
        self.assertEqual(host.calls, [(ROUTE_MCP_CANCEL, {"call_id": "c1", "reason": LOCAL_MCP_CANCELLED})])
        gateway.cancel_in_background("", "r1", "t1")
        await asyncio.sleep(0)
        self.assertEqual(len(host.calls), 1)

    async def test_unexpected_exception_is_a_protocol_error(self) -> None:
        gateway = McpGateway(post=_FakeHost({ROUTE_MCP_CALL: ValueError("bad json")}))
        result = await gateway.call({"name": "mcp__a__b", "thread_id": "t1"})
        self.assertEqual(result.code, LOCAL_MCP_PROTOCOL_ERROR)


class CallErrorClassificationTests(unittest.IsolatedAsyncioTestCase):
    async def call_with(self, error: BaseException) -> Any:
        return await McpGateway(post=_FakeHost({ROUTE_MCP_CALL: error})).call(dict(_CALL))

    async def test_422_is_a_rejected_request_with_status_and_body_in_the_log(self) -> None:
        body = {"detail": "unattended: invalid type: boolean `false`, expected struct Unattended"}
        with self.assertLogs("app.mcp.gateway_errors", level="WARNING") as logs:
            result = await self.call_with(_status_error(422, body))
        self.assertEqual((result.code, result.message), (LOCAL_MCP_PROTOCOL_ERROR, REJECTED_MESSAGE.format(status=422)))
        self.assertIn("宿主拒绝了请求（HTTP 422", result.message)
        self.assertIn("status=422", logs.output[0])
        self.assertIn("expected struct Unattended", logs.output[0])

    async def test_other_4xx_without_a_structured_body_is_rejected(self) -> None:
        for status in (400, 401, 413):
            result = await self.call_with(_status_error(status))
            expected = (LOCAL_MCP_PROTOCOL_ERROR, REJECTED_MESSAGE.format(status=status))
            self.assertEqual((result.code, result.message), expected)

    async def test_5xx_stays_disabled_and_names_the_status(self) -> None:
        with self.assertLogs("app.mcp.gateway_errors", level="WARNING") as logs:
            result = await self.call_with(_status_error(503, {"error": "boom"}))
        self.assertEqual((result.code, result.message), (LOCAL_MCP_DISABLED, SERVER_ERROR_MESSAGE.format(status=503)))
        self.assertIn("status=503", logs.output[0])

    async def test_missing_route_and_connect_errors_are_plain_unavailable(self) -> None:
        for error in (_status_error(404), _status_error(501), httpx.ConnectError("refused")):
            result = await self.call_with(error)
            self.assertEqual((result.code, result.message), (LOCAL_MCP_DISABLED, UNAVAILABLE_MESSAGE))

    async def test_timeout_is_disabled_with_a_timeout_message(self) -> None:
        for error in (httpx.ReadTimeout("slow"), httpx.ConnectTimeout("slow")):
            result = await self.call_with(error)
            self.assertEqual((result.code, result.message), (LOCAL_MCP_DISABLED, TIMEOUT_MESSAGE))

    async def test_only_an_unparseable_body_says_unparseable(self) -> None:
        import json

        result = await self.call_with(json.JSONDecodeError("Expecting value", "<html>", 0))
        self.assertEqual((result.code, result.message), (LOCAL_MCP_PROTOCOL_ERROR, UNPARSEABLE_MESSAGE))
        other = await self.call_with(RuntimeError("x"))
        self.assertEqual(other.code, LOCAL_MCP_PROTOCOL_ERROR)
        self.assertNotEqual(other.message, UNPARSEABLE_MESSAGE)
        self.assertIn("RuntimeError", other.message)

    async def test_log_never_contains_the_arguments(self) -> None:
        payload = {**_CALL, "arguments": {"path": "secret-arg-value"}}
        gateway = McpGateway(post=_FakeHost({ROUTE_MCP_CALL: _status_error(422, {"detail": "bad"})}))
        with self.assertLogs("app.mcp.gateway_errors", level="WARNING") as logs:
            await gateway.call(payload)
        self.assertNotIn("secret-arg-value", "\n".join(logs.output))


class BodySummaryTests(unittest.TestCase):
    def test_summary_is_redacted_and_truncated(self) -> None:
        from app.mcp.constants import MCP_HOST_BODY_LOG_MAX_CHARS

        detail = "Authorization: Bearer abcd1234secretvalue at C:\\Users\\me\\x.txt " + "y" * 1000
        summary = body_summary(_status_error(422, {"detail": detail}))
        self.assertNotIn("abcd1234secretvalue", summary)
        self.assertNotIn("Users", summary)
        self.assertLessEqual(len(summary), MCP_HOST_BODY_LOG_MAX_CHARS + 1)
        self.assertTrue(summary.endswith("…"))

    def test_no_response_is_empty(self) -> None:
        self.assertEqual(body_summary(ValueError("x")), "")
        self.assertEqual(body_summary(None), "")


class ParseTests(unittest.TestCase):
    def test_ok_result(self) -> None:
        result = parse_call_result(
            {"status": "ok", "content": [{"type": "text", "text": "hi"}, "junk"], "is_error": True}
        )
        self.assertEqual((result.content, result.is_error), ([{"type": "text", "text": "hi"}], True))
        self.assertFalse(result.truncated)

    def test_structured_and_truncated_are_read(self) -> None:
        result = parse_call_result({"status": "ok", "content": [], "structured": {"a": 1}, "truncated": True})
        self.assertEqual((result.structured, result.truncated), ({"a": 1}, True))
        self.assertIsNone(parse_call_result({"status": "ok", "structured_content": {"a": 1}}).structured)

    def test_safety_auto_allowed_is_read_only_when_true(self) -> None:
        self.assertTrue(parse_call_result({"status": "ok", "safety_auto_allowed": True}).safety_auto_allowed)
        self.assertFalse(parse_call_result({"status": "ok", "safety_auto_allowed": "yes"}).safety_auto_allowed)
        self.assertFalse(parse_call_result({"status": "ok"}).safety_auto_allowed)

    def test_server_rule_allowed_is_read_only_when_true(self) -> None:
        self.assertTrue(parse_call_result({"status": "ok", "server_rule_allowed": True}).server_rule_allowed)
        self.assertFalse(parse_call_result({"status": "ok", "server_rule_allowed": 1}).server_rule_allowed)
        self.assertFalse(parse_call_result({"status": "ok"}).server_rule_allowed)

    def test_error_reads_error_code(self) -> None:
        result = parse_call_result({"status": "error", "error_code": LOCAL_MCP_TOOL_NOT_FOUND, "message": "gone"})
        self.assertEqual((result.code, result.message), (LOCAL_MCP_TOOL_NOT_FOUND, "gone"))
        self.assertEqual(parse_call_result({"status": "error"}).code, LOCAL_MCP_PROTOCOL_ERROR)

    def test_unknown_fields_are_tolerated(self) -> None:
        extra = {"future_field": {"x": 1}, "trace": [1, 2]}
        ok = parse_call_result({"status": "ok", "content": [{"type": "text", "text": "hi", "meta": 1}], **extra})
        self.assertEqual((ok.status, ok.content[0]["text"]), (CALL_STATUS_OK, "hi"))
        error = parse_call_result({"status": "error", "error_code": LOCAL_MCP_TOOL_NOT_FOUND, **extra})
        self.assertEqual(error.code, LOCAL_MCP_TOOL_NOT_FOUND)
        approval = parse_call_result({"status": CALL_STATUS_APPROVAL_REQUIRED, "approval_id": "a1", **extra})
        self.assertEqual(approval.approval["approval_id"], "a1")

    def test_approval_required_keeps_the_card_fields(self) -> None:
        result = parse_call_result({"status": CALL_STATUS_APPROVAL_REQUIRED, "approval_id": "a1", "server": "fs"})
        self.assertEqual(result.approval["approval_id"], "a1")

    def test_approval_required_reads_the_nested_card_from_the_host(self) -> None:
        """宿主 ``CallResponse::ApprovalRequired { approval }`` 序列化后卡片在 ``approval`` 里。"""
        diff = {"previous": {"description": "old"}, "current": {"description": "new"}}
        card = {"approval_id": "a1", "server": "fs", "choices": ["once"], "changed_diff": diff}
        result = parse_call_result({"status": CALL_STATUS_APPROVAL_REQUIRED, "approval": card})
        self.assertEqual((result.approval["approval_id"], result.approval["server"]), ("a1", "fs"))
        self.assertEqual(result.approval["changed_diff"], diff)

    def test_unknown_status_and_non_dict(self) -> None:
        self.assertEqual(parse_call_result({"status": "weird"}).code, LOCAL_MCP_PROTOCOL_ERROR)
        self.assertEqual(parse_call_result([1]).code, LOCAL_MCP_PROTOCOL_ERROR)


if __name__ == "__main__":
    unittest.main()
