"""Complex(harness)prompt 管线回归 + Lite 管线字节等价基线。"""

from __future__ import annotations

import unittest

from app.agent.prompts import PromptBuilder
from app.agent.prompts.agent_guides import SKILL_AUTHORING_SENTENCE
from app.agent.prompts.core import (
    COMPLEX_SUBAGENT_GUIDE,
    CORE_PRINCIPLES,
    IDENTITY_PROMPT,
    ROLE_PROMPT,
    SUBAGENT_GUIDE,
)
from app.agent.prompts.modes.agent_mode import (
    COMPLEXITY_ROUTING_GUIDE,
    LITE_TODO_BASE_GUIDE,
    TODO_TOOL_GUIDE,
)
from app.agent.prompts.modes.chat_mode import CHAT_ROLE_PROMPT
from app.agent.prompts.modes.complex_mode import COMPLEX_ROLE_PROMPT
from app.agent.prompts.shell_runtime_rules import get_shell_runtime_rules
from app.agent.services.mode_policy import MODE_AGENT, MODE_CHAT
from app.config import config as _cfg
from app.primitives.tools import StructuredTool
from app.skills.constants import SKILL_INSTALL_TOOL_NAME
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


def _state(mode: str, *, harness: bool = False, task_brief: str = "") -> dict:
    return {
        "chat_mode": mode,
        "long_term_memory": "",
        "harness": harness,
        "task_brief": task_brief,
    }


class ComplexModePromptTests(unittest.IsolatedAsyncioTestCase):
    async def test_complex_uses_own_identity(self) -> None:
        builder = PromptBuilder()
        text = await builder.build(_state(MODE_AGENT, harness=True), [_tool("read")])
        self.assertIn(COMPLEX_ROLE_PROMPT, text)
        # Lite / Chat 身份不得渗入。
        self.assertNotIn(ROLE_PROMPT, text)
        self.assertNotIn(CHAT_ROLE_PROMPT, text)
        # 共享安全/工具规则照常注入(单一来源)。
        self.assertIn(get_shell_runtime_rules(), text)

    async def test_complex_ignores_db_agent_prompt(self) -> None:
        # 仿 chat 先例:DB 级 agent 提示词是 Lite 全能力身份真相源,复用会
        # 让 harness 协议被能力宣言压制(2026-06-10 边界失效根因同款)。
        builder = PromptBuilder(engine=_FakeEngine())
        text = await builder.build(_state(MODE_AGENT, harness=True), [_tool("read")])
        self.assertNotIn(_DB_AGENT_PROMPT, text)
        self.assertIn(COMPLEX_ROLE_PROMPT, text)

    async def test_complex_uses_short_subagent_guide_only(self) -> None:
        # plan_todos 接管进度跟踪:即便工具在场,TODO/COMPLEXITY 指南也不注入。
        # subagent 只注入 Complex 短指南,不重复注入 Lite 长指南。
        builder = PromptBuilder()
        tools = [_tool(SUBAGENT_TOOL_NAME), _tool("todo_write"), _tool("ask_user")]
        text = await builder.build(_state(MODE_AGENT, harness=True), tools)
        self.assertNotIn(LITE_TODO_BASE_GUIDE, text)
        self.assertNotIn(TODO_TOOL_GUIDE, text)
        self.assertNotIn(COMPLEXITY_ROUTING_GUIDE, text)
        self.assertNotIn(SUBAGENT_GUIDE, text)
        self.assertIn(COMPLEX_SUBAGENT_GUIDE, text)

    async def test_skill_authoring_hint_renders_under_harness(self) -> None:
        # 这段以前挂在"用户提到创建技能"的措辞门控后面，而调用点多传了一个参数，
        # 于是 harness 下只要用户真提起建技能就会 TypeError——门控替它挡了很久。
        original_skills_dir = _cfg.skills_dir
        _cfg.skills_dir = "/tmp/skills"
        try:
            builder = PromptBuilder()
            text = await builder.build(_state(MODE_AGENT, harness=True), [_tool(SKILL_INSTALL_TOOL_NAME)])
        finally:
            _cfg.skills_dir = original_skills_dir
        self.assertIn("<skills>", text)
        self.assertIn(SKILL_AUTHORING_SENTENCE, text)

    async def test_complex_role_starts_with_identity_and_keeps_principles(self) -> None:
        self.assertTrue(COMPLEX_ROLE_PROMPT.startswith(IDENTITY_PROMPT))
        self.assertTrue(COMPLEX_ROLE_PROMPT.endswith(CORE_PRINCIPLES))
        text = await PromptBuilder().build(_state(MODE_AGENT, harness=True), [_tool("read")])
        self.assertIn("</host_protection>\n\n<identity>", text)

    async def test_task_brief_stays_out_of_the_system_prompt(self) -> None:
        # 说明书每轮由 Planner 重新生成，进 system 会让下一轮整段前缀缓存失效；它走系统消息的 head。
        builder = PromptBuilder()
        brief = "目标：生成季度报表\n验收标准：output.xlsx 存在"
        before = await builder.build(_state(MODE_AGENT, harness=True), [_tool("read")])
        after = await builder.build(_state(MODE_AGENT, harness=True, task_brief=brief), [_tool("read")])
        self.assertNotIn(brief, after)
        self.assertEqual(before, after)

    async def test_project_instructions_are_shared_and_precede_memory(self) -> None:
        builder = PromptBuilder()
        state = _state(MODE_AGENT, harness=True)
        state["project_agent_instructions"] = "团队规则：先运行测试"
        state["long_term_memory"] = "项目记忆：使用 Tauri"

        text = await builder.build(state, [_tool("read")])

        self.assertIn("<project_instructions>", text)
        self.assertIn("团队规则：先运行测试", text)
        self.assertLess(text.index("<project_instructions>"), text.index("<long_term_memory>"))

    async def test_chat_mode_beats_harness_flag(self) -> None:
        # 纵深防御:即便 state 异常携带 harness=True,chat 只读管线优先。
        builder = PromptBuilder()
        text = await builder.build(_state(MODE_CHAT, harness=True), [_tool("read")])
        self.assertIn(CHAT_ROLE_PROMPT, text)
        self.assertNotIn(COMPLEX_ROLE_PROMPT, text)


class LitePipelineEquivalenceTests(unittest.IsolatedAsyncioTestCase):
    """Lite(agent)管线字节等价:加入 harness 维度后输出不回归。"""

    async def test_lite_output_identical_with_and_without_harness_key(self) -> None:
        builder = PromptBuilder()
        tools = [_tool("read"), _tool(SUBAGENT_TOOL_NAME), _tool("todo_write"), _tool("ask_user")]
        legacy_state = {"chat_mode": MODE_AGENT, "long_term_memory": ""}
        text_legacy = await builder.build(legacy_state, tools)
        text_explicit = await builder.build(_state(MODE_AGENT, harness=False), tools)
        self.assertEqual(text_legacy, text_explicit)
        self.assertIn(ROLE_PROMPT, text_legacy)
        self.assertIn(SUBAGENT_GUIDE, text_legacy)
        self.assertNotIn(COMPLEX_ROLE_PROMPT, text_legacy)


if __name__ == "__main__":
    unittest.main()
