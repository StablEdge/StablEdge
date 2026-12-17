"""延迟调用：元工具、解包与执行层按真实工具名守门。"""

from __future__ import annotations

import json
import unittest
from unittest.mock import patch

from pydantic import BaseModel

from app.agent.nodes import tool_node as tool_node_module
from app.agent.nodes.tool_node import make_tool_node
from app.agent.services import mode_policy
from app.agent.services.mode_policy import (
    MODE_AGENT,
    MODE_CHAT,
    bind_with_deferred,
    deferred_tool_names,
    filter_tools_by_mode,
    is_tool_allowed,
)
from app.agent.services.tool_protocol import (
    canonical_tool_identity,
    is_readonly_tool_call,
    unwrap_deferred_call,
)
from app.primitives.config import RunnableConfig
from app.primitives.messages import AIMessage, ToolMessage
from app.primitives.tools import StructuredTool
from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME, TOOL_SEARCH_TOOL_NAME
from app.tools.deferred_tools import make_deferred_meta_tools, search_tools


class _PathArgs(BaseModel):
    path: str
    content: str = ""


def _tool(name: str, description: str, invoked: list[tuple[str, dict]] | None = None) -> StructuredTool:
    async def _run(**kwargs) -> str:
        if invoked is not None:
            invoked.append((name, kwargs))
        return "ok"

    return StructuredTool.from_function(coroutine=_run, name=name, description=description, args_schema=_PathArgs)


async def _noop_event(name, data, **_kwargs):  # noqa: ARG001
    """节点外没有 LangGraph 父 run，自定义事件无处可投。"""


def _deferred(call_id: str, name: str, arguments) -> dict:
    return {"id": call_id, "name": CALL_DEFERRED_TOOL_NAME, "args": {"name": name, "arguments": arguments}}


class UnwrapTests(unittest.TestCase):
    def test_deferred_call_becomes_the_real_call_with_the_same_id(self) -> None:
        call = unwrap_deferred_call(_deferred("c1", "secret_env", {"path": "a.txt"}))
        self.assertEqual(call, {"id": "c1", "name": "secret_env", "args": {"path": "a.txt"}, "deferred": True})

    def test_json_string_arguments_are_decoded(self) -> None:
        call = unwrap_deferred_call(_deferred("c1", "pdf_read", '{"path": "a.txt"}'))
        self.assertEqual((call["name"], call["args"]), ("pdf_read", {"path": "a.txt"}))

    def test_unusable_arguments_keep_the_outer_call(self) -> None:
        for bad in (
            _deferred("c1", "", {}),
            _deferred("c1", CALL_DEFERRED_TOOL_NAME, {}),
            _deferred("c1", TOOL_SEARCH_TOOL_NAME, {"query": "x"}),
            _deferred("c1", "pdf_read", "{not json"),
            _deferred("c1", "pdf_read", [1, 2]),
        ):
            self.assertEqual(unwrap_deferred_call(bad)["name"], CALL_DEFERRED_TOOL_NAME)

    def test_other_calls_are_copied_unchanged(self) -> None:
        call = {"id": "c1", "name": "pdf_read", "args": {"path": "a"}}
        self.assertEqual(unwrap_deferred_call(call), call)

    def test_identity_and_readonly_follow_the_real_tool(self) -> None:
        args = {"name": "text_file", "arguments": {"action": "read", "path": "a"}}
        self.assertEqual(canonical_tool_identity(CALL_DEFERRED_TOOL_NAME, args), ("text_file", "read"))
        self.assertTrue(is_readonly_tool_call(CALL_DEFERRED_TOOL_NAME, args))
        args["arguments"]["action"] = "create"
        self.assertFalse(is_readonly_tool_call(CALL_DEFERRED_TOOL_NAME, args))


class ModePolicyTests(unittest.TestCase):
    def setUp(self) -> None:
        self.base = [_tool("pdf_read", "读文件"), _tool("plugin_pack_x", "办公文档")]
        self.all_tools = self.base + make_deferred_meta_tools(self.base)

    def test_meta_tools_never_pass_ordinary_filtering(self) -> None:
        for mode in (MODE_AGENT, MODE_CHAT):
            names = {t.name for t in filter_tools_by_mode(self.all_tools, mode)}
            self.assertNotIn(TOOL_SEARCH_TOOL_NAME, names)
            self.assertNotIn(CALL_DEFERRED_TOOL_NAME, names)

    def test_meta_tools_are_executable_in_every_ordinary_mode(self) -> None:
        for mode in (MODE_AGENT, MODE_CHAT):
            self.assertTrue(is_tool_allowed(TOOL_SEARCH_TOOL_NAME, mode))
        self.assertFalse(is_tool_allowed(TOOL_SEARCH_TOOL_NAME, MODE_AGENT, task_builder=True))

    def test_unattended_runs_can_always_look_up_definitions(self) -> None:
        from app.agent.services.unattended_policy import is_tool_allowed_unattended

        self.assertTrue(is_tool_allowed_unattended(TOOL_SEARCH_TOOL_NAME, "read-only", ["pdf_read"]))
        self.assertFalse(is_tool_allowed_unattended("secret_env", "read-only", ["pdf_read"]))

    def test_deferred_tools_leave_the_bound_list_and_meta_tools_join(self) -> None:
        with patch.object(mode_policy, "LOW_FREQUENCY_DEFERRED_TOOLS", frozenset({"plugin_pack_x"})):
            deferred = deferred_tool_names(self.base)
        self.assertEqual(deferred, ["plugin_pack_x"])
        bound = {t.name for t in bind_with_deferred(self.base, self.all_tools, deferred)}
        self.assertEqual(bound, {"pdf_read", TOOL_SEARCH_TOOL_NAME, CALL_DEFERRED_TOOL_NAME})

    def test_meta_tools_join_even_when_nothing_is_deferred(self) -> None:
        bound = {t.name for t in bind_with_deferred(self.base, self.all_tools, [])}
        self.assertEqual(bound, {"pdf_read", "plugin_pack_x", TOOL_SEARCH_TOOL_NAME, CALL_DEFERRED_TOOL_NAME})


class ToolSearchTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.catalog = [
            _tool("docx_tool", "读写 Word、PowerPoint 文档"),
            _tool("secret_env", "管理密钥环境变量"),
            _tool("write_note", "新建文件"),
            _tool("pdf_read", "读取文件内容"),
        ]
        self.search = next(t for t in make_deferred_meta_tools(self.catalog) if t.name == TOOL_SEARCH_TOOL_NAME)

    def test_select_returns_named_tools_in_order(self) -> None:
        found = search_tools(self.catalog, "select:secret_env, docx_tool,missing")
        self.assertEqual([t.name for t in found], ["secret_env", "docx_tool"])

    def test_keywords_rank_name_hits_first(self) -> None:
        found = search_tools(self.catalog, "文件 note")
        self.assertEqual([t.name for t in found], ["write_note", "pdf_read"])

    async def test_search_returns_the_wire_definition(self) -> None:
        output = await self.search.ainvoke(
            {"query": "select:docx_tool"},
            config={"metadata": {"chat_mode": MODE_AGENT}},
        )
        [definition] = json.loads(output)
        self.assertEqual(definition["name"], "docx_tool")
        self.assertIn("path", definition["parameters"]["properties"])

    async def test_search_hides_team_only_tools_outside_the_office(self) -> None:
        catalog = [*self.catalog, _tool("team_member", "派活给成员")]
        search = next(t for t in make_deferred_meta_tools(catalog) if t.name == TOOL_SEARCH_TOOL_NAME)
        output = await search.ainvoke({"query": "select:team_member"}, config={"metadata": {"chat_mode": MODE_AGENT}})
        self.assertIn("没有找到", output)

    def test_context_forks_may_look_up_definitions(self) -> None:
        from app.agent.context_fork import is_fork_allowed_call

        self.assertTrue(is_fork_allowed_call("readonly", TOOL_SEARCH_TOOL_NAME, {"query": "select:office"}))
        self.assertTrue(is_fork_allowed_call("readonly", "office", {"action": "read_content"}))
        self.assertFalse(is_fork_allowed_call("readonly", "office", {"action": "apply_changes"}))

    async def test_search_only_sees_tools_of_the_current_mode(self) -> None:
        output = await self.search.ainvoke(
            {"query": "select:write_note,pdf_read"},
            config={"metadata": {"chat_mode": MODE_CHAT}},
        )
        self.assertEqual([d["name"] for d in json.loads(output)], ["pdf_read"])


class SkillConfirmationTests(unittest.IsolatedAsyncioTestCase):
    async def test_looking_up_a_definition_never_asks_under_a_skill_allowlist(self) -> None:
        from app.agent.nodes import tool_confirm

        metadata = {"agent_safety_confirmation_enabled": True, "skill_allowed_tools": ["pdf_read"]}
        with patch.object(tool_confirm.permission_manager, "request_approval", side_effect=AssertionError):
            result = await tool_confirm.confirm_before_run(
                TOOL_SEARCH_TOOL_NAME, {"query": "select:office"}, "c1", metadata, {"metadata": metadata}
            )
        self.assertFalse(result.blocked_message)


class ToolNodeTests(unittest.IsolatedAsyncioTestCase):
    async def _run(self, calls: list[dict], chat_mode: str) -> tuple[dict, list[tuple[str, dict]]]:
        invoked: list[tuple[str, dict]] = []
        base = [_tool("secret_env", "新建文件", invoked), _tool("pdf_read", "读文件", invoked)]
        node = make_tool_node(base + make_deferred_meta_tools(base))

        async def _swallow(name, data, **_kwargs):  # noqa: ARG001
            """节点外没有 LangGraph 父 run，自定义事件无处可投。"""

        state = {
            "messages": [AIMessage(content="", tool_calls=calls)],
            "tool_results": [],
            "chat_mode": chat_mode,
            "safety_confirmation_override": False,
        }
        with patch.object(tool_node_module, "dispatch", _swallow):
            update = await node(state, {"metadata": {"thread_id": "t1"}})  # type: ignore[arg-type]
        return update, invoked

    async def test_deferred_call_runs_the_real_tool_and_records_its_name(self) -> None:
        update, invoked = await self._run([_deferred("c1", "secret_env", {"path": "a.txt"})], MODE_AGENT)
        self.assertEqual(invoked, [("secret_env", {"path": "a.txt", "content": ""})])
        [result] = update["tool_results"]
        self.assertEqual((result["tool_call_id"], result["tool_name"]), ("c1", "secret_env"))
        self.assertTrue(result["success"])
        [message] = update["messages"]
        self.assertIsInstance(message, ToolMessage)
        self.assertEqual(message.tool_call_id, "c1")

    async def test_the_real_tool_run_knows_it_was_deferred(self) -> None:
        seen: list[bool] = []

        async def _run(path: str, config: RunnableConfig = None) -> str:  # type: ignore[assignment]
            seen.append(bool((config or {}).get("metadata", {}).get("deferred_call")))
            return "ok"

        probe = StructuredTool.from_function(coroutine=_run, name="probe", description="probe")
        node = make_tool_node([probe])
        calls = [_deferred("c1", "probe", {"path": "a"}), {"id": "c2", "name": "probe", "args": {"path": "b"}}]
        state = {"messages": [AIMessage(content="", tool_calls=calls)], "tool_results": [], "chat_mode": MODE_AGENT}
        with patch.object(tool_node_module, "dispatch", new=_noop_event):
            await node(state, {"metadata": {"thread_id": "t1"}})  # type: ignore[arg-type]
        self.assertEqual(seen, [True, False])

    async def test_chat_guard_applies_to_the_real_tool(self) -> None:
        update, invoked = await self._run([_deferred("c1", "secret_env", {"path": "a.txt"})], MODE_CHAT)
        self.assertEqual(invoked, [])
        [result] = update["tool_results"]
        self.assertFalse(result["success"])
        self.assertIn("secret_env", result["output"])

    async def test_unusable_deferred_call_explains_the_usage(self) -> None:
        update, invoked = await self._run([_deferred("c1", "", {})], MODE_AGENT)
        self.assertEqual(invoked, [])
        [result] = update["tool_results"]
        self.assertEqual(result["tool_name"], CALL_DEFERRED_TOOL_NAME)
        self.assertIn("tool_search", result["output"])

    async def test_unknown_target_is_an_unknown_tool(self) -> None:
        update, _invoked = await self._run([_deferred("c1", "nope", {})], MODE_AGENT)
        [result] = update["tool_results"]
        self.assertFalse(result["success"])
        self.assertIn("unknown tool 'nope'", result["output"])


if __name__ == "__main__":
    unittest.main()
