"""Subagent prompt 管线回归:独立身份、注入面收窄、覆写优先级。"""

from __future__ import annotations

import unittest

from app.agent.prompts import PromptBuilder
from app.agent.prompts.browser_rules import get_browser_rules
from app.agent.prompts.core import ROLE_PROMPT, SUBAGENT_GUIDE
from app.agent.prompts.file_rules import get_read_rules
from app.agent.prompts.modes.chat_mode import CHAT_ROLE_PROMPT
from app.agent.prompts.modes.subagent_mode import SUBAGENT_ROLE_PROMPT
from app.agent.prompts.shell_runtime_rules import get_shell_runtime_rules
from app.agent.services.mode_policy import PIPELINE_SUBAGENT
from app.primitives.tools import StructuredTool
from app.tools.delegate_constants import SUBAGENT_TOOL_NAME

#: 模拟 DAB agent_system_prompts 表返回的 Agent 全能力提示词。
_DB_AGENT_PROMPT = "你是全能桌面 Agent，可以创建 Word/Excel/PPT、运行代码、浏览网页。"


class _FakeEngine:
    async def get_agent_system_prompt(self, agent_name: str = "desktop") -> str:
        return _DB_AGENT_PROMPT

    async def get_model_profile(self, model_key: str) -> dict:
        return {}


def _tool(name: str) -> StructuredTool:
    async def _noop() -> str:
        return "ok"

    return StructuredTool.from_function(coroutine=_noop, name=name, description="fake")


def _subagent_builder(**kwargs) -> PromptBuilder:
    return PromptBuilder(pipeline_override=PIPELINE_SUBAGENT, **kwargs)


#: subagent 子图的 state:不携带 chat_mode / harness(管线由 override 指定)。
_SUB_STATE: dict = {"long_term_memory": ""}


class SubagentPromptTests(unittest.IsolatedAsyncioTestCase):
    async def test_subagent_uses_own_identity(self) -> None:
        text = await _subagent_builder().build(_SUB_STATE, [_tool("read")])
        self.assertIn(SUBAGENT_ROLE_PROMPT, text)
        # 主 Agent / Chat 身份不得渗入。
        self.assertNotIn(ROLE_PROMPT, text)
        self.assertNotIn(CHAT_ROLE_PROMPT, text)

    async def test_subagent_ignores_db_agent_prompt(self) -> None:
        # DB 级 agent 提示词是全能力身份真相源,只读子代理复用会复刻
        # 2026-06-10 chat 边界失效根因。
        text = await _subagent_builder(engine=_FakeEngine()).build(_SUB_STATE, [_tool("read")])
        self.assertNotIn(_DB_AGENT_PROMPT, text)
        self.assertIn(SUBAGENT_ROLE_PROMPT, text)

    async def test_subagent_sections_are_readonly_scoped(self) -> None:
        # 注入面与只读工具面一致:读规则在,写盘/shell runtime/递归派生指南必须不在。
        text = await _subagent_builder().build(_SUB_STATE, [_tool("read"), _tool(SUBAGENT_TOOL_NAME)])
        self.assertIn(get_read_rules(), text)
        self.assertNotIn(get_shell_runtime_rules(), text)
        self.assertNotIn(SUBAGENT_GUIDE, text)
        self.assertNotIn("file_modify", text)

    async def test_browser_rules_follow_tool_presence(self) -> None:
        no_browser = await _subagent_builder().build(_SUB_STATE, [_tool("read")])
        self.assertNotIn(get_browser_rules(), no_browser)
        with_browser = await _subagent_builder().build(_SUB_STATE, [_tool("read"), _tool("browser")])
        self.assertIn(get_browser_rules(), with_browser)

    async def test_pipeline_override_beats_mode_resolution(self) -> None:
        # 即便 state 异常携带 agent 模式 + harness,override 管线仍优先。
        state = {"long_term_memory": "", "chat_mode": "agent", "harness": True}
        text = await _subagent_builder().build(state, [_tool("read")])
        self.assertIn(SUBAGENT_ROLE_PROMPT, text)

    async def test_report_protocol_present(self) -> None:
        # 汇报协议是 delegate 结果提取的前提,必须出现在身份段。
        text = await _subagent_builder().build(_SUB_STATE, [_tool("read")])
        self.assertIn("report_result", text)


if __name__ == "__main__":
    unittest.main()
