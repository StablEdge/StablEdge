"""按模式解耦后的 system prompt 管线回归(agent / chat 各自独立验证)。"""

from __future__ import annotations

import unittest

from app.agent.context.cache_metadata import next_cache_epoch, structure_fingerprint
from app.agent.prompts import PromptBuilder
from app.agent.prompts.agent_guides import ARTIFACT_GUIDE, SKILL_AUTHORING_SENTENCE
from app.agent.prompts.browser_rules import get_browser_rules
from app.agent.prompts.core import ROLE_PROMPT, SUBAGENT_GUIDE
from app.agent.prompts.modes.agent_mode import (
    COMPLEXITY_ROUTING_GUIDE,
    LITE_TODO_BASE_GUIDE,
    OFFICE_VERSION_GUIDE,
    TODO_TOOL_GUIDE,
)
from app.agent.prompts.modes.chat_mode import CHAT_ROLE_PROMPT
from app.agent.prompts.runtime_hint import get_runtime_hint
from app.agent.prompts.shell_runtime_rules import get_shell_runtime_rules
from app.agent.prompts.web_research_rules import get_web_research_rules
from app.agent.services.mode_policy import MODE_AGENT, MODE_CHAT
from app.config import config as _cfg
from app.primitives.messages import HumanMessage
from app.primitives.tools import StructuredTool
from app.skills.constants import SKILL_INSTALL_TOOL_NAME
from app.skills.registry import SkillMetadata, SkillRegistry
from app.tools.delegate_constants import SUBAGENT_TOOL_NAME
from app.tools.memory_constants import LONG_TERM_MEMORY_CONTEXT_INTRO, MEMORY_BLOCK_EMPTY, MEMORY_RULES_BLOCK

from .file_rules import get_file_rules

#: 模拟 DAB agent_system_prompts 表返回的 Agent 全能力提示词。
_DB_AGENT_PROMPT = "你是全能桌面 Agent，可以创建 Word/Excel/PPT、运行代码、浏览网页。"


class _FakeEngine:
    """只实现 PromptBuilder 用到的两个方法的假 engine。"""

    async def get_agent_system_prompt(self, agent_name: str = "desktop") -> str:
        return _DB_AGENT_PROMPT

    async def get_model_profile(self, model_key: str) -> dict:
        return {}


def _tool(name: str) -> StructuredTool:
    async def _noop() -> str:
        return "ok"

    return StructuredTool.from_function(coroutine=_noop, name=name, description="fake")


def _state(mode: str) -> dict:
    return {"chat_mode": mode, "long_term_memory": "", "messages": []}


def _state_with_user(mode: str, text: str) -> dict:
    return {"chat_mode": mode, "long_term_memory": "", "messages": [HumanMessage(content=text)]}


def _skill_registry() -> SkillRegistry:
    registry = SkillRegistry()
    registry.register(SkillMetadata(name="pptx", description="PowerPoint PPTX 幻灯片"))
    registry.register(SkillMetadata(name="pdf", description="PDF 文档"))
    return registry


class ChatModePromptTests(unittest.IsolatedAsyncioTestCase):
    async def test_chat_mode_uses_readonly_identity_and_drops_write_sections(self) -> None:
        builder = PromptBuilder()
        text = await builder.build(_state(MODE_CHAT), [_tool("read")])
        self.assertIn(CHAT_ROLE_PROMPT, text)
        # Agent 身份与写盘教学模块（shell runtime/file 规则全文）不应出现。
        self.assertNotIn(ROLE_PROMPT, text)
        self.assertNotIn(get_shell_runtime_rules(), text)
        self.assertNotIn(get_file_rules(conversations_dir=_cfg.conversations_dir), text)

    async def test_chat_mode_ignores_db_agent_prompt(self) -> None:
        # 2026-06-10 边界失效根因回归:chat 的 Layer 1 不得复用 DB 级 Agent
        # 全能力提示词,否则只读声明被能力宣言压制。
        builder = PromptBuilder(engine=_FakeEngine())
        text = await builder.build(_state(MODE_CHAT), [_tool("read")])
        self.assertNotIn(_DB_AGENT_PROMPT, text)
        self.assertIn(CHAT_ROLE_PROMPT, text)

    async def test_agent_mode_keeps_db_prompt_and_identity(self) -> None:
        builder = PromptBuilder(engine=_FakeEngine())
        text = await builder.build(_state(MODE_AGENT), [_tool("read")])
        self.assertIn(_DB_AGENT_PROMPT, text)
        self.assertNotIn(CHAT_ROLE_PROMPT, text)

    async def test_agent_mode_output_unchanged(self) -> None:
        builder = PromptBuilder()
        text = await builder.build(_state(MODE_AGENT), [_tool("read")])
        self.assertNotIn(CHAT_ROLE_PROMPT, text)
        self.assertIn(ROLE_PROMPT, text)
        # agent 模式照常注入文件/shell runtime 规则。
        self.assertIn(get_shell_runtime_rules(), text)
        self.assertIn(get_file_rules(conversations_dir=_cfg.conversations_dir), text)

    async def test_missing_chat_mode_falls_back_to_agent(self) -> None:
        builder = PromptBuilder()
        text = await builder.build({"long_term_memory": ""}, [_tool("read")])
        self.assertNotIn(CHAT_ROLE_PROMPT, text)

    async def test_long_term_memory_includes_scope_rules(self) -> None:
        builder = PromptBuilder()
        text = await builder.build({"long_term_memory": "## Project memory\nUse Tauri"}, [_tool("read")])
        self.assertIn(LONG_TERM_MEMORY_CONTEXT_INTRO, text)
        self.assertIn("## Project memory", text)

    async def test_memory_rules_follow_memory_tool_availability(self) -> None:
        builder = PromptBuilder()
        with_tool = await builder.build({"long_term_memory": MEMORY_BLOCK_EMPTY}, [_tool("memory")])
        without_tool = await builder.build({"long_term_memory": MEMORY_BLOCK_EMPTY}, [_tool("read")])
        self.assertIn(MEMORY_RULES_BLOCK, with_tool)
        # 规则属于静态段，记忆属于快照段，规则在前。
        self.assertLess(with_tool.index("</memory_rules>"), with_tool.index("<long_term_memory>"))
        self.assertNotIn("<memory_rules>", without_tool)
        self.assertIn(f"{LONG_TERM_MEMORY_CONTEXT_INTRO}\n\n{MEMORY_BLOCK_EMPTY}", without_tool)

    async def test_unknown_mode_falls_back_to_agent_pipeline(self) -> None:
        builder = PromptBuilder()
        text = await builder.build(_state("bogus-mode"), [_tool("read")])
        self.assertNotIn(CHAT_ROLE_PROMPT, text)
        self.assertIn(get_shell_runtime_rules(), text)


class AgentModePipelineTests(unittest.IsolatedAsyncioTestCase):
    """Agent Lite 的稳定基础提示与设置控制的细粒度指南。"""

    def setUp(self) -> None:
        self._original_granular_todos = _cfg.lite_granular_todos_enabled
        _cfg.lite_granular_todos_enabled = False

    def tearDown(self) -> None:
        _cfg.lite_granular_todos_enabled = self._original_granular_todos

    async def test_granular_guides_injected_in_order_when_enabled(self) -> None:
        _cfg.lite_granular_todos_enabled = True
        builder = PromptBuilder()
        tools = [_tool(SUBAGENT_TOOL_NAME), _tool("todo_write"), _tool("ask_user")]
        text = await builder.build(_state_with_user(MODE_AGENT, "请实现一个多步骤功能"), tools)
        self.assertIn(SUBAGENT_GUIDE, text)
        self.assertIn(LITE_TODO_BASE_GUIDE, text)
        self.assertIn(TODO_TOOL_GUIDE, text)
        self.assertIn(COMPLEXITY_ROUTING_GUIDE, text)
        # 段落顺序:基础 todo → 细粒度 todo → complexity → runtime。
        self.assertLess(text.index(LITE_TODO_BASE_GUIDE), text.index(TODO_TOOL_GUIDE))
        self.assertLess(text.index(TODO_TOOL_GUIDE), text.index(COMPLEXITY_ROUTING_GUIDE))
        self.assertLess(text.index(COMPLEXITY_ROUTING_GUIDE), text.index(get_runtime_hint()))

    async def test_base_guide_is_stable_across_question_and_execution_text(self) -> None:
        builder = PromptBuilder()
        tools = [_tool("todo_write"), _tool("ask_user")]
        question = await builder.build(_state_with_user(MODE_AGENT, "这个函数做什么？"), tools)
        execution = await builder.build(_state_with_user(MODE_AGENT, "实现多步骤功能"), tools)
        self.assertEqual(question, execution)
        for text in (question, execution):
            self.assertIn(LITE_TODO_BASE_GUIDE, text)
            self.assertNotIn(TODO_TOOL_GUIDE, text)
            self.assertNotIn(COMPLEXITY_ROUTING_GUIDE, text)

    async def test_granular_guides_do_not_depend_on_user_text_when_enabled(self) -> None:
        _cfg.lite_granular_todos_enabled = True
        builder = PromptBuilder()
        tools = [_tool("todo_write"), _tool("ask_user")]
        question = await builder.build(_state_with_user(MODE_AGENT, "这个函数做什么？"), tools)
        execution = await builder.build(_state_with_user(MODE_AGENT, "实现多步骤功能"), tools)
        self.assertEqual(question, execution)
        for text in (question, execution):
            self.assertIn(LITE_TODO_BASE_GUIDE, text)
            self.assertIn(TODO_TOOL_GUIDE, text)
            self.assertIn(COMPLEXITY_ROUTING_GUIDE, text)

    async def test_granular_setting_creates_one_cache_boundary_then_stabilizes(self) -> None:
        builder = PromptBuilder()
        tools = [_tool("todo_write"), _tool("ask_user")]
        base = await builder.build(_state_with_user(MODE_AGENT, "实现功能"), tools)
        base_fingerprint = structure_fingerprint(
            system_content=base,
            model_key="test-model",
            scope_fingerprint="sha256:scope",
            invoked_skills={},
            skill_allowed_tools=[],
            tools=tools,
        )

        _cfg.lite_granular_todos_enabled = True
        detailed = await builder.build(_state_with_user(MODE_AGENT, "实现功能"), tools)
        detailed_again = await builder.build(_state_with_user(MODE_AGENT, "这个函数做什么？"), tools)
        detailed_fingerprint = structure_fingerprint(
            system_content=detailed,
            model_key="test-model",
            scope_fingerprint="sha256:scope",
            invoked_skills={},
            skill_allowed_tools=[],
            tools=tools,
        )
        detailed_again_fingerprint = structure_fingerprint(
            system_content=detailed_again,
            model_key="test-model",
            scope_fingerprint="sha256:scope",
            invoked_skills={},
            skill_allowed_tools=[],
            tools=tools,
        )

        self.assertNotEqual(base_fingerprint, detailed_fingerprint)
        self.assertEqual(detailed_fingerprint, detailed_again_fingerprint)
        self.assertEqual(
            next_cache_epoch(
                8,
                previous_structure_fingerprint=base_fingerprint,
                new_structure_fingerprint=detailed_fingerprint,
                compact_succeeded=False,
            ),
            9,
        )
        self.assertEqual(
            next_cache_epoch(
                9,
                previous_structure_fingerprint=detailed_fingerprint,
                new_structure_fingerprint=detailed_again_fingerprint,
                compact_succeeded=False,
            ),
            9,
        )

    async def test_simple_question_still_follows_the_tool_surface(self) -> None:
        # 一句寒暄不改变工具面:subagent 工具在,指南就在;granular todo 由设置关着,
        # 所以不在;browser_open 不是 browser 工具,浏览器规则同样不在。
        builder = PromptBuilder(skill_registry=_skill_registry())
        tools = [_tool(SUBAGENT_TOOL_NAME), _tool("todo_write"), _tool("ask_user"), _tool("browser_open")]
        text = await builder.build(_state_with_user(MODE_AGENT, "你好啊，你可以做什么？"), tools)
        self.assertIn(SUBAGENT_GUIDE, text)
        self.assertIn(LITE_TODO_BASE_GUIDE, text)
        self.assertNotIn(TODO_TOOL_GUIDE, text)
        self.assertNotIn(COMPLEXITY_ROUTING_GUIDE, text)
        self.assertNotIn("<browser_rules>", text)
        self.assertIn("<skills>", text)
        self.assertIn('skill(action="search")', text)
        self.assertNotIn("- pptx:", text)
        self.assertNotIn("- pdf:", text)

    async def test_subagent_guide_does_not_depend_on_user_text(self) -> None:
        builder = PromptBuilder()
        tools = [_tool(SUBAGENT_TOOL_NAME)]
        summon = await builder.build(_state_with_user(MODE_AGENT, "请召唤三个子代理并行调研这个问题"), tools)
        question = await builder.build(_state_with_user(MODE_AGENT, "这样对吗？"), tools)
        self.assertEqual(summon, question)
        self.assertIn(SUBAGENT_GUIDE, question)

    async def test_browser_rules_do_not_depend_on_user_text(self) -> None:
        builder = PromptBuilder()
        tools = [_tool("browser")]
        mentioned = await builder.build(_state_with_user(MODE_AGENT, "帮我打开 https://example.com"), tools)
        followup = await builder.build(_state_with_user(MODE_AGENT, "继续"), tools)
        self.assertEqual(mentioned, followup)
        self.assertIn(get_browser_rules(), followup)

    async def test_web_research_rules_follow_search_and_fetch_tool_surface(self) -> None:
        builder = PromptBuilder()
        with_search = await builder.build(_state(MODE_AGENT), [_tool("web_search")])
        with_fetch = await builder.build(_state(MODE_AGENT), [_tool("fetch_page")])
        without_research = await builder.build(_state(MODE_AGENT), [_tool("read")])

        self.assertIn(get_web_research_rules(), with_search)
        self.assertIn(get_web_research_rules(), with_fetch)
        self.assertNotIn(get_web_research_rules(), without_research)

    async def test_skill_authoring_hint_follows_the_install_tool(self) -> None:
        original_skills_dir = _cfg.skills_dir
        _cfg.skills_dir = "/tmp/skills"
        try:
            builder = PromptBuilder()
            authoring = await builder.build(
                _state_with_user(MODE_AGENT, "帮我创建技能"), [_tool(SKILL_INSTALL_TOOL_NAME)]
            )
            unrelated = await builder.build(_state_with_user(MODE_AGENT, "继续"), [_tool(SKILL_INSTALL_TOOL_NAME)])
            without_tool = await builder.build(_state_with_user(MODE_AGENT, "帮我创建技能"), [_tool("read")])
        finally:
            _cfg.skills_dir = original_skills_dir
        self.assertEqual(authoring, unrelated)
        self.assertIn(SKILL_AUTHORING_SENTENCE, unrelated)
        self.assertIn("<skills>", unrelated)
        self.assertIn(SKILL_INSTALL_TOOL_NAME, unrelated)
        self.assertNotIn(SKILL_AUTHORING_SENTENCE, without_tool)

    async def test_skills_and_deliverables_blocks_name_their_tools(self) -> None:
        builder = PromptBuilder(skill_registry=_skill_registry())
        tools = [_tool("skill"), _tool("artifact_report"), _tool("office"), _tool("todo_write")]
        text = await builder.build(_state(MODE_AGENT), tools)
        skills = text[text.index("<skills>") : text.index("</skills>")]
        self.assertIn('skill(action="search")', skills)
        deliverables = text[text.index("<deliverables>") : text.index("</deliverables>")]
        for name in ("artifact_report", "office checkpoint", "todo_write"):
            self.assertIn(name, deliverables)
        self.assertIn(ARTIFACT_GUIDE, deliverables)
        self.assertIn(OFFICE_VERSION_GUIDE, deliverables)
        self.assertIn(LITE_TODO_BASE_GUIDE, deliverables)

    async def test_deliverables_follow_the_tool_surface(self) -> None:
        builder = PromptBuilder()
        only_artifact = await builder.build(_state(MODE_AGENT), [_tool("artifact_report")])
        self.assertIn("<deliverables>", only_artifact)
        self.assertNotIn(OFFICE_VERSION_GUIDE, only_artifact)
        none = await builder.build(_state(MODE_AGENT), [_tool("read")])
        self.assertNotIn("<deliverables>", none)
        self.assertNotIn("<skills>", none)

    async def test_host_protection_is_separated_from_identity_by_blank_line(self) -> None:
        text = await PromptBuilder().build(_state(MODE_AGENT), [_tool("read")])
        self.assertIn("</host_protection>\n\n<identity>", text)
        self.assertIn("</identity>\n\n<core_principles>", text)

    async def test_guides_absent_without_tools(self) -> None:
        builder = PromptBuilder()
        text = await builder.build(_state(MODE_AGENT), [_tool("read")])
        self.assertNotIn(SUBAGENT_GUIDE, text)
        self.assertNotIn(LITE_TODO_BASE_GUIDE, text)
        self.assertNotIn(TODO_TOOL_GUIDE, text)
        self.assertNotIn(COMPLEXITY_ROUTING_GUIDE, text)

    async def test_override_suppresses_subagent_guide(self) -> None:
        # subagent(override prompt)实例不得再注入 SUBAGENT_GUIDE(防递归派生)。
        builder = PromptBuilder(system_prompt_override="你是子代理。")
        text = await builder.build(_state(MODE_AGENT), [_tool(SUBAGENT_TOOL_NAME)])
        self.assertNotIn(SUBAGENT_GUIDE, text)
        self.assertIn("你是子代理。", text)


class ChatModePipelineTests(unittest.IsolatedAsyncioTestCase):
    """chat 管线极简性:即便工具列表异常携带写工具,提示段落也不跟随注入。"""

    async def test_chat_pipeline_keeps_runtime_and_excludes_guides(self) -> None:
        builder = PromptBuilder()
        # 模拟异常路径:工具未被过滤(防御性)——chat 管线不做工具条件注入。
        tools = [_tool("read"), _tool(SUBAGENT_TOOL_NAME), _tool("todo_write"), _tool("ask_user")]
        text = await builder.build(_state(MODE_CHAT), tools)
        self.assertIn(CHAT_ROLE_PROMPT, text)
        self.assertIn(get_runtime_hint(), text)
        self.assertNotIn(SUBAGENT_GUIDE, text)
        self.assertNotIn(LITE_TODO_BASE_GUIDE, text)
        self.assertNotIn(TODO_TOOL_GUIDE, text)
        self.assertNotIn(COMPLEXITY_ROUTING_GUIDE, text)


if __name__ == "__main__":
    unittest.main()
