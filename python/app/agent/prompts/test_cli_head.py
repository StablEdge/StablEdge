"""本地 CLI 索引在 head 的 ``cli_index`` 键：内容、稳定性、截断、宿主不可用与失败不影响这一轮。"""

from __future__ import annotations

import unittest
from typing import Any

from app.agent.prompts.cli_head import CLI_INDEX_HEAD_PROVIDER, CLI_USAGE_NOTE, cli_index_text
from app.agent.prompts.definition import decide_head, value_fingerprint
from app.agent.prompts.definition_keys import HEAD_CLI_INDEX, HEAD_KEYS, HEAD_MCP
from app.agent.prompts.definition_providers import TURN_START, compute_values
from app.cli.constants import CLI_INDEX_LINE_MAX_CHARS, CLI_INDEX_MAX_CHARS, ROUTE_CLI_INDEX
from app.cli.gateway import CliGateway, CliIndexTool, set_gateway_for_tests
from app.runtime.context import current_thread_id

_TOOLS = {
    "tools": [
        {
            "name": "say",
            "summary": "牛说话",
            "secret_env_names": [],
            "invocation": "npx --yes --ignore-scripts cowsay@1.6.0",
        },
        {"name": "gh", "summary": "GitHub CLI", "secret_env_names": ["GH_TOKEN"], "invocation": "gh"},
        {"name": "ffmpeg", "summary": "", "secret_env_names": [], "invocation": "ffmpeg.exe"},
    ]
}


def _host(reply: Any) -> CliGateway:
    async def _post(route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG001
        assert route == ROUTE_CLI_INDEX
        if isinstance(reply, Exception):
            raise reply
        return reply

    return CliGateway(post=_post)


class CliHeadTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.addCleanup(set_gateway_for_tests, None)
        token = current_thread_id.set("t1")
        self.addCleanup(current_thread_id.reset, token)

    async def head_values(self) -> dict[str, Any]:
        return await compute_values((CLI_INDEX_HEAD_PROVIDER,), TURN_START, {})

    def test_key_is_registered_right_after_mcp(self) -> None:
        self.assertEqual(HEAD_KEYS[HEAD_KEYS.index(HEAD_MCP) + 1], HEAD_CLI_INDEX)

    async def test_value_is_note_plus_sorted_index_and_stable(self) -> None:
        set_gateway_for_tests(_host(_TOOLS))
        value = (await self.head_values())[HEAD_CLI_INDEX]
        # 金样：整段逐字固定，改书写规则会让已有对话的 head 重发，必须是有意为之。
        self.assertEqual(
            value,
            CLI_USAGE_NOTE + "\n"
            "- ffmpeg: run `ffmpeg.exe`\n"
            "- gh: GitHub CLI; secret env: GH_TOKEN\n"
            "- say: 牛说话; run `npx --yes --ignore-scripts cowsay@1.6.0`",
        )
        head = decide_head({HEAD_CLI_INDEX: value}, {HEAD_CLI_INDEX: value_fingerprint(value)})
        self.assertEqual(head.entries, {})

    def test_note_routes_through_terminal_approval_and_never_promises_bypass(self) -> None:
        lowered = CLI_USAGE_NOTE.lower()
        self.assertIn("terminal", lowered)
        self.assertIn("approval", lowered)
        self.assertIn("secret_env", lowered)
        for phrase in ("without approval", "no approval", "skip approval", "pre-approved", "auto-approved"):
            self.assertNotIn(phrase, lowered)

    async def test_host_unavailable_does_not_emit_the_key(self) -> None:
        set_gateway_for_tests(CliGateway("http://127.0.0.1:0"))
        self.assertEqual(await self.head_values(), {})

    async def test_host_failure_never_fails_the_turn(self) -> None:
        set_gateway_for_tests(_host(ConnectionError("down")))
        values = await self.head_values()
        self.assertEqual(values, {HEAD_CLI_INDEX: ""})
        self.assertEqual(decide_head(values, {}).entries, {})

    async def test_never_had_tools_means_no_key_and_gone_writes_a_clear(self) -> None:
        set_gateway_for_tests(_host({"tools": []}))
        values = await self.head_values()
        self.assertEqual(decide_head(values, {}).entries, {})
        self.assertEqual(decide_head(values, {HEAD_CLI_INDEX: "fp"}).entries, {HEAD_CLI_INDEX: None})

    def test_long_index_is_truncated_with_an_omitted_count(self) -> None:
        tools = [CliIndexTool(f"tool{i:03d}", "x" * 80) for i in range(60)]
        text = cli_index_text(tools)
        self.assertLessEqual(len(text), CLI_INDEX_MAX_CHARS)
        last = text.splitlines()[-1]
        shown = len(text.splitlines()) - 2
        self.assertEqual(last, f"- ({60 - shown} more not shown)")
        line = cli_index_text([CliIndexTool("gh", "y" * (CLI_INDEX_LINE_MAX_CHARS * 2))]).splitlines()[-1]
        self.assertEqual(len(line), CLI_INDEX_LINE_MAX_CHARS)

    def test_registered_path_is_listed_last_as_a_fallback(self) -> None:
        jq = CliIndexTool("jq", "JSON", ("JQ_KEY",), "jq", "D:\\tools\\jq\\jq.exe")
        same = CliIndexTool("rg", "", (), "C:\\rg.exe", "C:\\rg.exe")
        lines = cli_index_text([jq, same]).splitlines()
        self.assertEqual(lines[1], "- jq: JSON; secret env: JQ_KEY; path `D:\\tools\\jq\\jq.exe`")
        self.assertEqual(lines[2], "- rg: run `C:\\rg.exe`")
        self.assertIn("run the listed path", CLI_USAGE_NOTE)
        # 超长时先截掉的是行尾的路径，用途与密钥变量名保留。
        deep = CliIndexTool("deep", "summary", ("TOKEN",), "deep", "C:\\" + "d\\" * CLI_INDEX_LINE_MAX_CHARS)
        line = cli_index_text([deep]).splitlines()[-1]
        self.assertTrue(line.startswith("- deep: summary; secret env: TOKEN; path `C:\\"))
        self.assertEqual(len(line), CLI_INDEX_LINE_MAX_CHARS)

    def test_duplicates_are_dropped_and_order_is_input_independent(self) -> None:
        a, b = CliIndexTool("a", "1"), CliIndexTool("b", "2")
        self.assertEqual(cli_index_text([b, a, CliIndexTool("a", "dup")]), cli_index_text([a, b]))
        self.assertEqual(cli_index_text([]), "")


if __name__ == "__main__":
    unittest.main()
