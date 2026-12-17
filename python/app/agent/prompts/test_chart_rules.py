"""图表提示词片段：上限与前端常量一致、只在面向用户的管线注入、示例本身是合法 DSL。"""

from __future__ import annotations

import json
import re
import unittest
from pathlib import Path

from app.agent.prompts import PromptBuilder, chart_rules
from app.agent.prompts.chart_rules import CHART_FENCE_LANGUAGE, CHART_RULES, get_chart_rules
from app.agent.services.mode_policy import MODE_AGENT, MODE_CHAT, PIPELINE_SUBAGENT
from app.primitives.tools import StructuredTool

_FRONTEND_CONSTANTS = Path(__file__).resolve().parents[4] / "src/features/chat/chart/constants.ts"
_SHARED_NAMES = (
    "CHART_SPEC_VERSION",
    "CHART_MAX_ROWS",
    "CHART_MAX_COLUMNS",
    "CHART_MAX_SERIES",
    "CHART_MAX_POINTS",
)
_ALLOWED_KEYS = {"v", "type", "title", "unit", "columns", "rows", "x", "y", "series", "value", "stack"}


def _tool(name: str) -> StructuredTool:
    async def _noop() -> str:
        return "ok"

    return StructuredTool.from_function(coroutine=_noop, name=name, description="fake")


def _frontend_value(name: str) -> str:
    source = _FRONTEND_CONSTANTS.read_text(encoding="utf-8")
    match = re.search(rf"export const {name} = ([^;]+);", source)
    assert match, name
    return match.group(1).strip().strip('"').replace("_", "")


class ChartRulesConstantsTests(unittest.TestCase):
    def test_limits_match_frontend_constants(self) -> None:
        for name in _SHARED_NAMES:
            self.assertEqual(str(getattr(chart_rules, name)), _frontend_value(name), name)

    def test_fence_language_matches_frontend(self) -> None:
        self.assertEqual(CHART_FENCE_LANGUAGE, _frontend_value("CHART_FENCE_LANGUAGE"))

    def test_examples_are_valid_json_with_allowed_keys_only(self) -> None:
        blocks = re.findall(rf"```{CHART_FENCE_LANGUAGE}\n(.+?)\n```", CHART_RULES, re.S)
        self.assertGreaterEqual(len(blocks), 1)
        self.assertLessEqual(len(blocks), 2)
        for block in blocks:
            spec = json.loads(block)
            self.assertEqual(spec["v"], chart_rules.CHART_SPEC_VERSION)
            self.assertLessEqual(set(spec), _ALLOWED_KEYS)

    def test_rules_mention_limits(self) -> None:
        text = get_chart_rules()
        for value in (chart_rules.CHART_MAX_ROWS, chart_rules.CHART_MAX_POINTS):
            self.assertIn(str(value), text)


class ChartRulesInjectionTests(unittest.IsolatedAsyncioTestCase):
    async def test_injected_for_agent_and_chat(self) -> None:
        for mode in (MODE_AGENT, MODE_CHAT):
            text = await PromptBuilder().build({"chat_mode": mode, "long_term_memory": ""}, [_tool("read")])
            self.assertEqual(text.count(CHART_RULES), 1, mode)

    async def test_not_injected_for_subagent(self) -> None:
        builder = PromptBuilder(pipeline_override=PIPELINE_SUBAGENT)
        text = await builder.build({"long_term_memory": ""}, [_tool("read")])
        self.assertNotIn(CHART_RULES, text)


if __name__ == "__main__":
    unittest.main()
