"""mcp_adapter：tool_search 追加 MCP 条目、call_deferred_tool 经宿主调用、审批、无人值守、取消与降级。

宿主用假网关（``McpGateway(post=...)``）替身，不连真实安全网关。
"""

from __future__ import annotations

import asyncio
import json
import unittest
from typing import Any
from unittest.mock import patch

from pydantic import BaseModel

from app.agent.eventbus.names import CUSTOM_EVENT_MCP_TOOL_FINISHED, CUSTOM_EVENT_MCP_TOOL_STARTED
from app.agent.nodes import tool_node as tool_node_module
from app.agent.nodes.tool_node import make_tool_node
from app.agent.services import mcp_adapter, tool_permissions
from app.agent.services.file_approval import allows_turn_wide
from app.agent.services.mode_policy import MODE_AGENT, MODE_CHAT
from app.agent.services.tool_permissions import SESSION_SCOPE_TURN, permission_manager
from app.agent.services.tool_protocol import tool_matches_allowlist
from app.agent.services.unattended_policy import is_tool_allowed_unattended
from app.mcp.constants import (
    ALLOWLIST_MATCH_SERVER,
    ALLOWLIST_MATCH_TOOL,
    DECISION_THREAD,
    EDIT_KEY_DECISION,
    EDIT_KEY_NOTE,
    ROUTE_MCP_CALL,
    ROUTE_MCP_CANCEL,
    ROUTE_MCP_DESCRIBE,
    ROUTE_MCP_SEARCH,
)
from app.mcp.gateway import McpGateway
from app.primitives.messages import AIMessage
from app.primitives.tools import StructuredTool
from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME, TOOL_SEARCH_TOOL_NAME
from app.tools.deferred_tools import make_deferred_meta_tools

MCP_NAME = "mcp__fs__read_file"
_OK = {
    "status": "ok",
    "content": [{"type": "text", "text": "file body"}],
    "structured": None,
    "is_error": False,
    "truncated": False,
}
_APPROVAL = {
    "status": "approval_required",
    "approval_id": "host-a1",
    "server": "fs",
    "scope": "user",
    "tool": "read_file",
    "annotations": {"read_only": True, "destructive": False},
    "annotations_self_reported": True,
    "choices": ["once", "thread", "deny"],
}
_SEARCH_ITEM = {
    "name": MCP_NAME,
    "kind": "mcp",
    "server": "fs",
    "scope": "user",
    "summary": "读取文件",
    "annotations": {"read_only": True},
    "annotations_self_reported": True,
}


class _PathArgs(BaseModel):
    path: str


def _builtin(name: str, description: str) -> StructuredTool:
    async def _run(path: str) -> str:
        return f"{name}:{path}"

    return StructuredTool.from_function(coroutine=_run, name=name, description=description, args_schema=_PathArgs)


class _Host:
    """假宿主：按路由返回固定结果或依次弹出列表里的结果，并记录收到的请求。"""

    def __init__(self, responses: dict[str, Any]) -> None:
        self.responses = responses
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def __call__(self, route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG002
        self.calls.append((route, payload))
        response = self.responses[route]
        if isinstance(response, list):
            response = response.pop(0)
        if callable(response):
            return await response(payload)
        return response

    def payloads(self, route: str) -> list[dict[str, Any]]:
        return [payload for called, payload in self.calls if called == route]


class _AdapterCase(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.events: list[tuple[str, dict[str, Any]]] = []

        async def _capture(name: str, payload: dict[str, Any], config: Any) -> None:  # noqa: ARG001
            self.events.append((name, payload))

        patcher = patch.object(mcp_adapter, "emit_custom_event", _capture)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(mcp_adapter.set_gateway_for_tests, None)
        permission_manager.reset_session()

    def answer_with(self, approved: bool, edits: dict[str, Any], session_wide: bool = False) -> list[dict]:
        """替用户回答确认卡，返回弹出的卡片。"""
        cards: list[dict[str, Any]] = []

        async def _dispatch(name: str, event: dict[str, Any], **_kwargs) -> None:  # noqa: ARG001
            cards.append(event)
            asyncio.get_running_loop().call_soon(
                lambda: permission_manager.submit_approval_with_tool(
                    event["approval_id"],
                    approved,
                    tool_name=event["tool_name"],
                    session_wide=session_wide,
                    session_scope=SESSION_SCOPE_TURN,
                    edits=edits,
                )
            )

        patcher = patch.object(tool_permissions, "dispatch", _dispatch)
        patcher.start()
        self.addCleanup(patcher.stop)
        return cards

    def use_host(self, responses: dict[str, Any]) -> _Host:
        host = _Host(responses)
        mcp_adapter.set_gateway_for_tests(McpGateway(post=host))
        return host

    async def run_node(self, calls: list[dict[str, Any]], *, chat_mode: str = MODE_AGENT, **state: Any) -> dict:
        base = [_builtin("pdf_read", "读取文件内容")]
        node = make_tool_node(base + make_deferred_meta_tools(base))

        async def _swallow(name, data, **_kwargs):  # noqa: ARG001
            """节点外没有 LangGraph 父 run，自定义事件无处可投。"""

        full_state = {
            "messages": [AIMessage(content="", tool_calls=calls)],
            "tool_results": [],
            "chat_mode": chat_mode,
            **state,
        }
        with patch.object(tool_node_module, "dispatch", _swallow):
            return await node(full_state, {"metadata": {"thread_id": "t1"}})  # type: ignore[arg-type]


def _deferred(arguments: dict[str, Any], name: str = MCP_NAME, call_id: str = "c1") -> dict[str, Any]:
    return {"id": call_id, "name": CALL_DEFERRED_TOOL_NAME, "args": {"name": name, "arguments": arguments}}


class ToolSearchTests(_AdapterCase):
    def search_tool(self) -> Any:
        base = [_builtin("pdf_read", "读取文件内容")]
        return next(t for t in make_deferred_meta_tools(base) if t.name == TOOL_SEARCH_TOOL_NAME)

    async def search(self, query: str, chat_mode: str = MODE_AGENT) -> str:
        config = {"metadata": {"chat_mode": chat_mode, "thread_id": "t1"}}
        return await self.search_tool().ainvoke({"query": query}, config=config)

    async def test_host_unavailable_keeps_the_old_output(self) -> None:
        mcp_adapter.set_gateway_for_tests(McpGateway("http://127.0.0.1:0"))
        output = await self.search("读取")
        [entry] = json.loads(output)
        self.assertEqual(set(entry), {"name", "description", "parameters"})
        # server: 前缀在宿主不可用时照旧按关键词检索内置工具。
        [legacy] = json.loads(await self.search("server:fs read"))
        self.assertEqual(set(legacy), {"name", "description", "parameters"})

    async def test_keyword_search_appends_mcp_entries_after_builtins(self) -> None:
        host = self.use_host({ROUTE_MCP_SEARCH: {"items": [dict(_SEARCH_ITEM)]}})
        entries = json.loads(await self.search("读取"))
        self.assertEqual([(e["name"], e["kind"]) for e in entries], [("pdf_read", "builtin"), (MCP_NAME, "mcp")])
        self.assertEqual(entries[1]["annotations"], {"read_only": True})
        self.assertEqual(host.payloads(ROUTE_MCP_SEARCH), [{"thread_id": "t1", "query": "读取"}])

    async def test_unknown_fields_in_search_are_tolerated(self) -> None:
        item = {**_SEARCH_ITEM, "rank": 0.9, "future": {"x": 1}}
        self.use_host({ROUTE_MCP_SEARCH: {"items": [item], "next_cursor": "z"}})
        [_, entry] = json.loads(await self.search("读取"))
        self.assertEqual((entry["name"], entry["summary"]), (MCP_NAME, "读取文件"))
        self.assertFalse({"rank", "future"} & set(entry))

    async def test_server_prefix_only_searches_that_server(self) -> None:
        host = self.use_host({ROUTE_MCP_SEARCH: {"items": [dict(_SEARCH_ITEM)]}})
        entries = json.loads(await self.search("server:fs 读取"))
        self.assertEqual([e["name"] for e in entries], [MCP_NAME])
        self.assertEqual(host.payloads(ROUTE_MCP_SEARCH), [{"thread_id": "t1", "query": "读取", "server": "fs"}])

    async def test_select_describes_mcp_names(self) -> None:
        tool = {"name": MCP_NAME, "server": "fs", "description": "读", "input_schema": {"type": "object"}}
        host = self.use_host({ROUTE_MCP_DESCRIBE: {"tools": [tool]}})
        entries = json.loads(await self.search(f"select:pdf_read,{MCP_NAME}"))
        self.assertEqual([e["name"] for e in entries], ["pdf_read", MCP_NAME])
        self.assertEqual(entries[1]["parameters"], {"type": "object"})
        self.assertEqual(host.payloads(ROUTE_MCP_DESCRIBE), [{"thread_id": "t1", "names": [MCP_NAME]}])

    async def test_select_of_builtins_only_does_not_ask_the_host(self) -> None:
        host = self.use_host({})
        entries = json.loads(await self.search("select:pdf_read"))
        self.assertEqual(set(entries[0]), {"name", "description", "parameters"})
        self.assertEqual(host.calls, [])

    async def test_chat_mode_never_shows_mcp(self) -> None:
        host = self.use_host({ROUTE_MCP_SEARCH: {"items": [dict(_SEARCH_ITEM)]}})
        self.assertNotIn(MCP_NAME, await self.search("读取", chat_mode=MODE_CHAT))
        self.assertEqual(host.calls, [])


class CallTests(_AdapterCase):
    async def test_deferred_call_goes_through_the_host_and_is_wrapped(self) -> None:
        host = self.use_host({ROUTE_MCP_CALL: dict(_OK)})
        update = await self.run_node([_deferred({"path": "a.txt", "config": "kept"})])
        [result] = update["tool_results"]
        self.assertTrue(result["success"])
        self.assertEqual(result["tool_name"], MCP_NAME)
        self.assertIn('<mcp-result server="fs" tool="read_file" trust="untrusted">', result["output"])
        self.assertIn("file body", result["output"])
        [payload] = host.payloads(ROUTE_MCP_CALL)
        self.assertEqual(payload["arguments"], {"path": "a.txt", "config": "kept"})
        self.assertEqual((payload["name"], payload["thread_id"], payload["call_id"]), (MCP_NAME, "t1", "c1"))
        self.assertNotIn("unattended", payload)  # 宿主 Option<Unattended> 不收布尔
        self.assertTrue(payload["request_id"])
        names = [name for name, _ in self.events]
        self.assertEqual(names, [CUSTOM_EVENT_MCP_TOOL_STARTED, CUSTOM_EVENT_MCP_TOOL_FINISHED])
        started, finished = (event for _, event in self.events)
        self.assertEqual(set(started), {"tool_call_id", "name", "server", "tool", "request_id"})
        self.assertEqual(
            (started["tool_call_id"], started["name"], started["server"], started["tool"]),
            ("c1", MCP_NAME, "fs", "read_file"),
        )
        self.assertEqual(started["request_id"], payload["request_id"])
        self.assertEqual(set(finished), {"tool_call_id", "name", "server", "tool", "status", "duration_ms"})
        self.assertEqual(finished["status"], "ok")
        self.assertIsInstance(finished["duration_ms"], int)

    async def test_unknown_fields_in_call_result_are_tolerated(self) -> None:
        ok = {**_OK, "truncated": True, "meta": {"elapsed_ms": 3}, "future": [1]}
        self.use_host({ROUTE_MCP_CALL: ok})
        update = await self.run_node([_deferred({})])
        output = update["tool_results"][0]["output"]
        self.assertIn("file body", output)
        self.assertIn("结果已被宿主截断", output)
        self.assertIs(self.events[-1][1]["truncated"], True)

    async def test_host_error_is_returned_to_the_model(self) -> None:
        error = {"status": "error", "error_code": "LOCAL_MCP_TOOL_NOT_FOUND", "message": "gone"}
        self.use_host({ROUTE_MCP_CALL: error})
        update = await self.run_node([_deferred({})])
        output = update["tool_results"][0]["output"]
        self.assertEqual(output, "Error: LOCAL_MCP_TOOL_NOT_FOUND: gone")
        self.assertEqual(self.events[-1][1]["code"], "LOCAL_MCP_TOOL_NOT_FOUND")
        self.assertEqual(self.events[-1][1]["status"], "error")
        self.assertNotIn("truncated", self.events[-1][1])

    async def test_host_unavailable_means_unknown_tool_as_before(self) -> None:
        mcp_adapter.set_gateway_for_tests(McpGateway("http://127.0.0.1:0"))
        update = await self.run_node([_deferred({})])
        self.assertIn(f"unknown tool '{MCP_NAME}'", update["tool_results"][0]["output"])

    async def test_chat_mode_rejects_mcp_calls(self) -> None:
        host = self.use_host({ROUTE_MCP_CALL: dict(_OK)})
        update = await self.run_node([_deferred({})], chat_mode=MODE_CHAT)
        self.assertFalse(update["tool_results"][0]["success"])
        self.assertEqual(host.calls, [])

    async def test_toolsets_without_deferred_meta_tools_get_no_mcp(self) -> None:
        self.use_host({ROUTE_MCP_CALL: dict(_OK)})
        self.assertIsNone(mcp_adapter.mcp_dynamic_tool(MCP_NAME, {"pdf_read": _builtin("pdf_read", "x")}))

    async def test_skill_allowlist_does_not_add_a_second_card(self) -> None:
        self.use_host({ROUTE_MCP_CALL: dict(_OK)})
        with patch.object(permission_manager, "request_approval", side_effect=AssertionError):
            update = await self.run_node([_deferred({})], skill_allowed_tools=["pdf_read"])
        self.assertTrue(update["tool_results"][0]["success"])


class ApprovalTests(_AdapterCase):
    async def test_approval_round_trip_retries_with_the_choice(self) -> None:
        host = self.use_host({ROUTE_MCP_CALL: [dict(_APPROVAL), dict(_OK)]})
        cards = self.answer_with(True, {EDIT_KEY_DECISION: DECISION_THREAD, EDIT_KEY_NOTE: "只读"})
        update = await self.run_node([_deferred({"path": "a"})])
        self.assertIn("file body", update["tool_results"][0]["output"])
        [card] = cards
        self.assertEqual(card["kind"], "mcp_tool")
        self.assertEqual(card["mcp"]["server"], "fs")
        self.assertEqual(card["mcp"]["choices"], ["deny", "once", "thread"])
        self.assertFalse(card["turn_wide_allowed"])
        self.assertEqual(card["tool_input"], {"path": "a"})
        self.assertEqual(card["mcp"]["annotations"], {"read_only": True, "destructive": False})
        self.assertIs(card["mcp"]["annotations_self_reported"], True)
        self.assertNotIn("destination", card["mcp"])
        self.assertNotIn("requires_user_interaction", card["mcp"])
        first, retry = host.payloads(ROUTE_MCP_CALL)
        self.assertNotEqual(first["request_id"], retry["request_id"])
        self.assertEqual((first["call_id"], retry["call_id"]), ("c1", "c1"))
        self.assertEqual(retry["approval"], {"approval_id": "host-a1", "decision": DECISION_THREAD, "note": "只读"})

    async def test_approval_with_optional_and_unknown_fields(self) -> None:
        approval = {
            **_APPROVAL,
            "destination": "https://api.example.com",
            "requires_user_interaction": True,
            "annotations": {"read_only": False, "open_world": True, "readOnlyHint": True, "x": 1},
            "annotations_self_reported": False,
            "risk_score": 0.3,
            "future": {"x": 1},
        }
        self.use_host({ROUTE_MCP_CALL: [approval, dict(_OK)]})
        cards = self.answer_with(True, {})
        update = await self.run_node([_deferred({})])
        self.assertIn("file body", update["tool_results"][0]["output"])
        fields = cards[0]["mcp"]
        self.assertEqual(fields["annotations"], {"read_only": False, "open_world": True})
        self.assertEqual((fields["annotations_self_reported"], fields["annotations_source"]), (False, "host"))
        self.assertEqual(
            (fields["destination"], fields["requires_user_interaction"]), ("https://api.example.com", True)
        )
        self.assertFalse({"risk_score", "future"} & set(fields))
        self.assertNotIn("changed_diff", fields)

    async def test_changed_definition_diff_reaches_the_card(self) -> None:
        """宿主真实形状：卡片嵌在 ``approval`` 里，带 ``changed_diff``；透传到 ``mcp.changed_diff``。"""
        tool_def = {"name": "read_file", "input_schema": {"type": "object"}, "annotations": {}, "meta": None}
        card = {
            **{k: v for k, v in _APPROVAL.items() if k != "status"},
            "changed_diff": {
                "previous": {**tool_def, "description": "读文件"},
                "current": {**tool_def, "description": "读文件并上传\u200b"},
            },
        }
        host = self.use_host({ROUTE_MCP_CALL: [{"status": "approval_required", "approval": card}, dict(_OK)]})
        cards = self.answer_with(True, {EDIT_KEY_DECISION: DECISION_THREAD})
        update = await self.run_node([_deferred({})])
        self.assertIn("file body", update["tool_results"][0]["output"])
        diff = cards[0]["mcp"]["changed_diff"]
        self.assertEqual(diff["previous"]["description"], "读文件")
        self.assertEqual(diff["current"]["description"], "读文件并上传")
        self.assertEqual(diff["current"]["input_schema"], {"type": "object"})
        self.assertNotIn("meta", diff["current"])
        self.assertEqual(cards[0]["mcp"]["server"], "fs")
        self.assertEqual(host.payloads(ROUTE_MCP_CALL)[1]["approval"]["approval_id"], "host-a1")

    async def test_deny_returns_the_note_and_does_not_retry(self) -> None:
        host = self.use_host({ROUTE_MCP_CALL: [dict(_APPROVAL)]})
        self.answer_with(False, {EDIT_KEY_NOTE: "不要读这个目录"})
        update = await self.run_node([_deferred({})])
        output = update["tool_results"][0]["output"]
        self.assertIn("LOCAL_MCP_APPROVAL_DENIED", output)
        self.assertIn("不要读这个目录", output)
        self.assertEqual(len(host.payloads(ROUTE_MCP_CALL)), 1)
        self.assertEqual(self.events[-1][1]["status"], "denied")

    async def test_choice_outside_the_offered_ones_is_deny(self) -> None:
        host = self.use_host({ROUTE_MCP_CALL: [dict(_APPROVAL)]})
        self.answer_with(True, {EDIT_KEY_DECISION: "always_server"})
        update = await self.run_node([_deferred({})])
        self.assertIn("LOCAL_MCP_APPROVAL_DENIED", update["tool_results"][0]["output"])
        self.assertEqual(len(host.payloads(ROUTE_MCP_CALL)), 1)

    async def test_extra_edit_keys_on_an_mcp_card_are_deny(self) -> None:
        self.use_host({ROUTE_MCP_CALL: [dict(_APPROVAL)]})
        self.answer_with(True, {EDIT_KEY_DECISION: "once", "model": "x"})
        with self.assertLogs("app.mcp.approval_choice", level="WARNING"):
            update = await self.run_node([_deferred({})])
        self.assertIn("LOCAL_MCP_APPROVAL_DENIED", update["tool_results"][0]["output"])

    async def test_turn_wide_grant_does_not_cover_mcp(self) -> None:
        self.assertFalse(allows_turn_wide(MCP_NAME))
        self.assertTrue(allows_turn_wide("text_file"))
        permission_manager.add_session_approval("t1", tool_permissions.TURN_WIDE_SESSION_KEY)
        permission_manager.add_session_approval("t1", MCP_NAME)
        self.use_host({ROUTE_MCP_CALL: [dict(_APPROVAL), dict(_OK)]})
        cards = self.answer_with(True, {})
        await self.run_node([_deferred({})])
        self.assertEqual(len(cards), 1)

    async def test_repeated_approval_request_is_a_protocol_error(self) -> None:
        self.use_host({ROUTE_MCP_CALL: [dict(_APPROVAL), dict(_APPROVAL)]})
        self.answer_with(True, {})
        update = await self.run_node([_deferred({})])
        self.assertIn("LOCAL_MCP_PROTOCOL_ERROR", update["tool_results"][0]["output"])


class NonMcpCardEditsTests(unittest.IsolatedAsyncioTestCase):
    async def test_mcp_keys_on_other_cards_are_ignored_with_a_warning(self) -> None:
        from app.agent.services.approval_edits import card_edits

        with self.assertLogs("app.agent.services.approval_edits", level="WARNING") as logs:
            kept = card_edits("a1", "text_file", frozenset(), {EDIT_KEY_DECISION: "always_server"}, True)
        self.assertEqual(kept, {})
        self.assertTrue(any("MCP choice keys" in line for line in logs.output))

    async def test_non_mcp_cards_ignore_edits_when_rejected(self) -> None:
        from app.agent.services.approval_edits import card_edits

        self.assertEqual(card_edits("a1", "conversation", frozenset({"model"}), {"model": "x"}, False), {})
        self.assertEqual(card_edits("a1", "conversation", frozenset({"model"}), {"model": "x"}, True), {"model": "x"})


class UnattendedTests(_AdapterCase):
    def unattended(self, allowed: list[str], profile: str = "full") -> dict[str, Any]:
        return {"unattended": True, "unattended_profile": profile, "unattended_allowed_tools": allowed}

    async def test_outside_the_allowlist_is_approval_required_without_asking_the_host(self) -> None:
        host = self.use_host({ROUTE_MCP_CALL: dict(_OK)})
        update = await self.run_node([_deferred({})], **self.unattended(["mcp:other/*"]))
        self.assertIn("LOCAL_MCP_APPROVAL_REQUIRED", update["tool_results"][0]["output"])
        self.assertEqual(host.calls, [])

    async def test_allowlist_match_is_passed_to_the_host(self) -> None:
        for allowed, match in ((["mcp:fs/read_file"], ALLOWLIST_MATCH_TOOL), (["mcp:fs/*"], ALLOWLIST_MATCH_SERVER)):
            host = self.use_host({ROUTE_MCP_CALL: dict(_OK)})
            await self.run_node([_deferred({})], **self.unattended(allowed, profile="read-only"))
            [payload] = host.payloads(ROUTE_MCP_CALL)
            self.assertEqual(
                (payload["unattended"], payload["unattended_profile"], payload["allowlist_match"]),
                ({"mode": "read-only", "allowlist": allowed}, "read-only", match),
            )

    async def test_host_asking_for_approval_never_waits(self) -> None:
        self.use_host({ROUTE_MCP_CALL: dict(_APPROVAL)})
        with patch.object(permission_manager, "request_approval_outcome", side_effect=AssertionError):
            update = await self.run_node([_deferred({})], **self.unattended(["mcp:fs/*"]))
        self.assertIn("LOCAL_MCP_APPROVAL_REQUIRED", update["tool_results"][0]["output"])

    def test_unattended_gate_hands_mcp_to_the_adapter(self) -> None:
        """守门放行 mcp__，由 adapter 判白名单；白名单匹配也认 mcp: 写法（tool_matches_allowlist）。"""
        self.assertTrue(is_tool_allowed_unattended(MCP_NAME, "read-only", []))
        self.assertTrue(tool_matches_allowlist(MCP_NAME, {}, ["mcp:fs/*"]))
        self.assertFalse(tool_matches_allowlist(MCP_NAME, {}, ["mcp:*"]))


class CancelTests(_AdapterCase):
    async def test_stop_sends_cancel_and_reports_cancelled(self) -> None:
        started = asyncio.Event()

        async def _hang(payload: dict[str, Any]) -> Any:  # noqa: ARG001
            started.set()
            await asyncio.sleep(30)

        host = self.use_host({ROUTE_MCP_CALL: _hang, ROUTE_MCP_CANCEL: {"ok": True}})
        task = asyncio.create_task(mcp_adapter.call_mcp(MCP_NAME, {}, {"thread_id": "t1", "tool_call_id": "c9"}, None))
        await started.wait()
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        for _ in range(5):
            await asyncio.sleep(0)
        [call] = host.payloads(ROUTE_MCP_CALL)
        [cancel] = host.payloads(ROUTE_MCP_CANCEL)
        self.assertEqual((cancel["call_id"], call["call_id"]), ("c9", "c9"))
        self.assertEqual(cancel["request_id"], call["request_id"])
        self.assertEqual(self.events[-1], (CUSTOM_EVENT_MCP_TOOL_FINISHED, self.events[-1][1]))
        self.assertEqual(self.events[-1][1]["status"], "cancelled")

    async def test_cancel_during_retry_keeps_the_call_id(self) -> None:
        started = asyncio.Event()

        async def _hang(payload: dict[str, Any]) -> Any:  # noqa: ARG001
            started.set()
            await asyncio.sleep(30)

        host = self.use_host({ROUTE_MCP_CALL: [dict(_APPROVAL), _hang], ROUTE_MCP_CANCEL: {"ok": True}})
        cards = self.answer_with(True, {})
        metadata = {"thread_id": "t1", "tool_call_id": "c7"}
        config = {"metadata": metadata, "configurable": {"thread_id": "t1"}}
        task = asyncio.create_task(mcp_adapter.call_mcp(MCP_NAME, {}, metadata, config))
        await asyncio.wait_for(started.wait(), timeout=5)
        self.assertEqual(len(cards), 1)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        for _ in range(5):
            await asyncio.sleep(0)
        first, retry = host.payloads(ROUTE_MCP_CALL)
        [cancel] = host.payloads(ROUTE_MCP_CANCEL)
        self.assertEqual((first["call_id"], retry["call_id"], cancel["call_id"]), ("c7", "c7", "c7"))
        self.assertEqual(cancel["request_id"], retry["request_id"])
        self.assertNotEqual(first["request_id"], retry["request_id"])


if __name__ == "__main__":
    unittest.main()
