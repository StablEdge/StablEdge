"""cli_adapter + tool_search：Agent 模式才追加 CLI 条目、最多 5 条、条目形状、没有 CLI 命中时输出逐字不变；
head 的 cli_index 与检索共用 cli_visible。"""

from __future__ import annotations

import json
import unittest
from typing import Any

from pydantic import BaseModel

from app.agent.prompts.cli_head import CLI_INDEX_HEAD_PROVIDER, CLI_USAGE_NOTE
from app.agent.services import mcp_adapter
from app.agent.services.cli_adapter import CLI_SEARCH_USAGE, cli_search_entries
from app.agent.services.mode_policy import MODE_AGENT, MODE_CHAT, MODE_PLAN
from app.cli.constants import CLI_SEARCH_MAX_RESULTS, ROUTE_CLI_INDEX
from app.cli.gateway import CliGateway, set_gateway_for_tests
from app.cli.visibility import cli_visible
from app.mcp.gateway import McpGateway
from app.primitives.tools import StructuredTool
from app.tools.deferred_tool_constants import TOOL_SEARCH_TOOL_NAME
from app.tools.deferred_tools import TOOL_SEARCH_DESCRIPTION, make_deferred_meta_tools

_LARK = {
    "name": "lark-cli",
    "summary": "飞书 / Lark 官方 CLI：消息、文档 | Feishu/Lark official CLI",
    "secret_env_names": ["LARK_APP_SECRET"],
    "invocation": "lark-cli",
}


def _host(tools: list[dict[str, Any]]) -> CliGateway:
    async def _post(route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG001
        assert route == ROUTE_CLI_INDEX
        return {"tools": tools}

    return CliGateway(post=_post)


class _Args(BaseModel):
    path: str


def _builtin(name: str, description: str) -> StructuredTool:
    async def _run(**_kwargs: Any) -> str:
        return "ok"

    return StructuredTool.from_function(coroutine=_run, name=name, description=description, args_schema=_Args)


def _metadata(chat_mode: str = MODE_AGENT, **extra: Any) -> dict[str, Any]:
    return {"chat_mode": chat_mode, "thread_id": "t1", **extra}


class _Case(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.addCleanup(set_gateway_for_tests, None)
        self.addCleanup(mcp_adapter.set_gateway_for_tests, None)
        mcp_adapter.set_gateway_for_tests(McpGateway("http://127.0.0.1:0"))

    async def search(self, query: str, metadata: dict[str, Any] | None = None) -> str:
        base = [_builtin("pdf_read", "读取文件内容")]
        tool = next(t for t in make_deferred_meta_tools(base) if t.name == TOOL_SEARCH_TOOL_NAME)
        return await tool.ainvoke({"query": query}, config={"metadata": metadata or _metadata()})


class VisibilityTests(_Case):
    def test_agent_modes_only_and_not_in_team_or_task_builder(self) -> None:
        set_gateway_for_tests(_host([]))
        self.assertTrue(cli_visible({"chat_mode": MODE_AGENT}))
        self.assertFalse(cli_visible({"chat_mode": MODE_PLAN}))
        self.assertTrue(cli_visible({}))
        self.assertFalse(cli_visible({"chat_mode": MODE_CHAT}))
        self.assertFalse(cli_visible({"chat_mode": MODE_AGENT, "team": {"x": 1}}))
        self.assertFalse(cli_visible({"chat_mode": MODE_AGENT, "task_builder": True}))
        set_gateway_for_tests(CliGateway("http://127.0.0.1:0"))
        self.assertFalse(cli_visible({"chat_mode": MODE_AGENT}))

    def test_head_provider_uses_the_same_visibility(self) -> None:
        set_gateway_for_tests(_host([]))
        self.assertIs(CLI_INDEX_HEAD_PROVIDER.applies, cli_visible)
        self.assertTrue(CLI_INDEX_HEAD_PROVIDER.applies({"chat_mode": MODE_AGENT}))
        self.assertFalse(CLI_INDEX_HEAD_PROVIDER.applies({"chat_mode": MODE_CHAT}))

    def test_head_note_points_to_tool_search(self) -> None:
        self.assertIn("tool_search", CLI_USAGE_NOTE)
        self.assertIn("service or platform", CLI_USAGE_NOTE)


class AdapterTests(_Case):
    async def test_entry_shape(self) -> None:
        set_gateway_for_tests(_host([_LARK]))
        [entry] = await cli_search_entries("飞书", _metadata())
        self.assertEqual(
            entry,
            {
                "name": "lark-cli",
                "kind": "cli",
                "summary": _LARK["summary"],
                "invocation": "lark-cli",
                "secret_env_names": ["LARK_APP_SECRET"],
                "usage": CLI_SEARCH_USAGE,
            },
        )
        self.assertIn("terminal", CLI_SEARCH_USAGE)

    async def test_entry_carries_the_registered_path_when_given(self) -> None:
        exe = "D:\\tools\\lark\\lark-cli.exe"
        set_gateway_for_tests(_host([{**_LARK, "path": exe}]))
        [entry] = await cli_search_entries("飞书", _metadata())
        self.assertEqual(entry["path"], exe)
        self.assertEqual(list(entry), ["name", "kind", "summary", "invocation", "path", "secret_env_names", "usage"])
        self.assertIn("path", CLI_SEARCH_USAGE)

    async def test_hidden_outside_agent_mode(self) -> None:
        set_gateway_for_tests(_host([_LARK]))
        self.assertEqual(await cli_search_entries("飞书", _metadata(MODE_CHAT)), [])
        self.assertEqual(await cli_search_entries("飞书", _metadata(task_builder=True)), [])

    async def test_at_most_five(self) -> None:
        many = [{**_LARK, "name": f"lark{i}"} for i in range(8)]
        set_gateway_for_tests(_host(many))
        self.assertEqual(len(await cli_search_entries("飞书", _metadata())), CLI_SEARCH_MAX_RESULTS)
        self.assertEqual(CLI_SEARCH_MAX_RESULTS, 5)


class ToolSearchTests(_Case):
    async def test_cli_entries_are_appended_after_builtins(self) -> None:
        set_gateway_for_tests(_host([{**_LARK, "summary": "读取飞书文档"}]))
        entries = json.loads(await self.search("读取"))
        self.assertEqual([(e["name"], e["kind"]) for e in entries], [("pdf_read", "builtin"), ("lark-cli", "cli")])

    async def test_cli_only_hit_is_returned(self) -> None:
        set_gateway_for_tests(_host([_LARK]))
        [entry] = json.loads(await self.search("select:cli:lark-cli"))
        self.assertEqual(entry["kind"], "cli")

    async def test_output_is_byte_identical_without_cli_hits(self) -> None:
        queries = ("读取", "select:pdf_read", "完全不存在的词")
        set_gateway_for_tests(CliGateway("http://127.0.0.1:0"))
        before = [await self.search(q) for q in queries]
        for gateway in (_host([]), _host([_LARK])):
            set_gateway_for_tests(gateway)
            self.assertEqual([await self.search(q) for q in queries], before)
        set_gateway_for_tests(_host([{**_LARK, "summary": "读取飞书文档"}]))
        self.assertEqual(await self.search("读取", _metadata(MODE_CHAT)), before[0])
        self.assertEqual(before[0], json.dumps(json.loads(before[0]), ensure_ascii=False))
        self.assertEqual(before[2], "没有找到与 '完全不存在的词' 匹配的工具。")

    def test_description_mentions_local_clis(self) -> None:
        self.assertIn("local CLIs", TOOL_SEARCH_DESCRIPTION)


if __name__ == "__main__":
    unittest.main()
