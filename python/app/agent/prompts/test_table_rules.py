"""单元格图片提示词片段：文本固定、只在面向用户的管线注入一次、紧跟在图表片段之后。"""

from __future__ import annotations

import unittest

from app.agent.prompts import PromptBuilder
from app.agent.prompts.chart_rules import CHART_RULES
from app.agent.prompts.table_rules import TABLE_RULES, get_table_rules
from app.agent.services.mode_policy import MODE_AGENT, MODE_CHAT, PIPELINE_SUBAGENT
from app.primitives.tools import StructuredTool

_HEADING = "### Images in tables"
_RULE_PREFIX = "\n- "
_RULE_COUNT = 3


def _tool(name: str) -> StructuredTool:
    async def _noop() -> str:
        return "ok"

    return StructuredTool.from_function(coroutine=_noop, name=name, description="fake")


class TableRulesTextTests(unittest.TestCase):
    def test_text_is_fixed_and_returned_as_is(self) -> None:
        self.assertIs(get_table_rules(), TABLE_RULES)
        self.assertEqual(get_table_rules(), get_table_rules())

    def test_starts_with_heading_and_has_three_rules(self) -> None:
        self.assertTrue(TABLE_RULES.startswith(f"\n\n{_HEADING}\n"))
        self.assertEqual(TABLE_RULES.count(_RULE_PREFIX), _RULE_COUNT)
        self.assertFalse(TABLE_RULES.endswith("\n"))

    def test_rules_cover_thumbnail_local_path_and_alt_text(self) -> None:
        for phrase in (
            "thumbnail",
            "at most one image in a cell",
            "workspace-relative path",
            "forward slashes",
            "`<...>`",
            "Remote http(s) images and data URLs are not displayed",
            "meaningful alt text",
        ):
            self.assertIn(phrase, TABLE_RULES, phrase)


class TableRulesInjectionTests(unittest.IsolatedAsyncioTestCase):
    async def test_injected_once_right_after_chart_rules_for_agent_and_chat(self) -> None:
        for mode in (MODE_AGENT, MODE_CHAT):
            text = await PromptBuilder().build({"chat_mode": mode, "long_term_memory": ""}, [_tool("read")])
            self.assertEqual(text.count(TABLE_RULES), 1, mode)
            self.assertEqual(text.count(_HEADING), 1, mode)
            # 各段去首尾空白后以空行拼接，片段自带的前导空行正好对上分隔符，所以能整段命中。
            chart_end = text.index(CHART_RULES) + len(CHART_RULES)
            self.assertTrue(text[chart_end:].startswith(TABLE_RULES), mode)

    async def test_not_injected_for_subagent(self) -> None:
        builder = PromptBuilder(pipeline_override=PIPELINE_SUBAGENT)
        text = await builder.build({"long_term_memory": ""}, [_tool("read")])
        self.assertNotIn(TABLE_RULES, text)
        self.assertNotIn(_HEADING, text)


if __name__ == "__main__":
    unittest.main()
