"""PromptBuilder — composes modular prompt pieces into a complete system prompt.

Supports three layers of prompt customization:
  1. Mode-level base: 模式专属角色基底（agent 取 agent_system_prompts 表 /
     ROLE_PROMPT 回落；chat 用专属只读身份，刻意不读 DB 提示词）
  2. Module-level: 按会话模式解耦的独立管线（见 `prompts/modes/`），每个
     模式自管本模式注入哪些段落、按什么条件注入
  3. Model-level: per-model system_prompt from agent_chat_models table (appended)

本类只保留模式无关的共享框架（长期记忆 / 远端会话场景 / Layer 3）与技能发现提示；
Layer 1 / Layer 2 一律经 `build_mode_base` / `build_mode_sections` 分发，
本文件不出现任何按模式分支。

Usage:
    builder = PromptBuilder(engine=engine, skill_registry=registry)
    system_prompt = await builder.build(state, tools, model_key="claude-sonnet-4")
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import TYPE_CHECKING

from app.agent.context.cache_metadata import fingerprint
from app.agent.context.context_cycle import ContextCycle
from app.agent.context.memory_block import long_term_memory_block, memory_rules_block
from app.agent.context.project_instructions import project_instructions_block
from app.agent.prompts.chart_rules import get_chart_rules
from app.agent.prompts.cicd_prompt import cicd_block, resident_tools
from app.agent.prompts.core import SAFETY_GUARD
from app.agent.prompts.current_model import current_model_block
from app.agent.prompts.deferred_tools import deferred_tools_block
from app.agent.prompts.definition import (
    DEFINITION_PROTOCOL,
    SNAPSHOT_HEAD_KEYS,
    SUBAGENT_DEFINITION_NOTE,
    segmented,
    snapshot_baseline,
)
from app.agent.prompts.definition_keys import HEAD_PLUGINS, HEAD_PREFERENCES, HEAD_QUESTION_RULES, HEAD_SUBAGENTS
from app.agent.prompts.focus_prompt import focus_block
from app.agent.prompts.mcp_head import mcp_system_section
from app.agent.prompts.modes import (
    CYCLE_PIPELINES,
    SUBAGENT_PIPELINES,
    ModePromptContext,
    build_mode_base,
    build_mode_sections,
    resolve_pipeline,
)
from app.agent.prompts.plugin_binding import plugin_binding_text
from app.agent.prompts.question_rules import question_rules_value
from app.agent.prompts.resolver import user_preferences_block
from app.agent.prompts.skill_prompt_constants import SKILL_SEARCH_HINT
from app.agent.prompts.table_rules import get_table_rules
from app.agent.services.mode_policy import deferred_tool_names
from app.agent.team.policy import team_from
from app.agent.team.prompts import lead_system_prompt
from app.primitives.tools import BaseTool

if TYPE_CHECKING:
    from app.agent.state import AgentState
    from app.llm.engine import LLMEngine
    from app.skills.registry import SkillRegistry

logger = logging.getLogger(__name__)


#: 快照基线里记录"快照所含项目指令"指纹的键。
SNAPSHOT_INSTRUCTIONS_KEY = "instructions"
#: system 各模块之间统一的分隔：模块自身不带首尾换行，由这里一次拼接，避免粘连或双空行。
SECTION_SEPARATOR = "\n\n"


def join_sections(sections: list[str]) -> str:
    """去掉空段与各段首尾空白，用空行拼成一份 system。"""
    return SECTION_SEPARATOR.join(section.strip() for section in sections if section and section.strip())


@dataclass(frozen=True, slots=True)
class PromptBuildResult:
    content: str
    skill_system_chars: int
    system_skill_names: frozenset[str]


@dataclass(frozen=True, slots=True)
class SystemSnapshot:
    """system 的快照段：项目指令、长期记忆，周期管线另加用户偏好、子代理目录与插件绑定；周期开始时生成一次。"""

    content: str
    baseline: dict[str, str | None]


def _root_project_instructions(state: AgentState) -> str:
    """快照只收工作区根规则：代码引用、工具目标路径带来的规则集只对当轮有效。"""
    root = state.get("project_instructions_snapshot")
    if isinstance(root, dict) and "content" in root:
        return str(root.get("content") or "")
    return str(state.get("project_agent_instructions") or "")


def snapshot_head_values(state: AgentState) -> dict[str, str]:
    """快照键（`SNAPSHOT_HEAD_KEYS`）本轮的取值；周期开始时写进快照段，周期内的变化走 head。"""
    return {
        HEAD_PREFERENCES: user_preferences_block(resolve_pipeline(state.get("chat_mode"), state)),
        HEAD_PLUGINS: plugin_binding_text(state.get("plugin_bindings")),
        HEAD_SUBAGENTS: str(state.get("subagent_catalog") or ""),
        HEAD_QUESTION_RULES: question_rules_value(state),
    }


def build_system_snapshot(state: AgentState, *, root_instructions: bool) -> SystemSnapshot:
    """*root_instructions* 为真表示周期管线：只收根规则，并带上用户偏好、子代理目录与插件绑定。"""
    instructions = _root_project_instructions(state) if root_instructions else state.get("project_agent_instructions")
    sections = [project_instructions_block(instructions)]
    sections.append(long_term_memory_block(state.get("long_term_memory")))
    baseline: dict[str, str | None] = {SNAPSHOT_INSTRUCTIONS_KEY: fingerprint((instructions or "").strip())}
    if root_instructions:
        values = snapshot_head_values(state)
        sections.extend(values[key] for key in SNAPSHOT_HEAD_KEYS)
        baseline.update(snapshot_baseline(values))
    return SystemSnapshot(content=join_sections(sections), baseline=baseline)


class PromptBuilder:
    def __init__(
        self,
        engine: LLMEngine | None = None,
        skill_registry: SkillRegistry | None = None,
        system_prompt_override: str | None = None,
        *,
        pipeline_override: str | None = None,
    ):
        self._engine = engine
        self._skill_registry = skill_registry
        self._system_prompt_override = system_prompt_override
        # 显式管线 id(如 PIPELINE_SUBAGENT):subagent 子图 state 不带
        # mode/harness,无法经裁决推导,由构造方注入;None 走正常裁决。
        self._pipeline_override = pipeline_override
        self._last_resolution_metadata: list[dict[str, str]] = []

    def _build_skill_catalog(
        self,
        *,
        exclude: set[str] | None = None,
    ) -> str:
        """Build the skill discovery hint without listing all installed skills."""
        if not self._skill_registry:
            return ""
        if not self._skill_registry.list_enabled():
            return ""
        return SKILL_SEARCH_HINT

    async def build_with_metadata(
        self,
        state: AgentState,
        tools: list[BaseTool],
        model_key: str | None = None,
    ) -> PromptBuildResult:
        ctx = ModePromptContext(
            state=state,
            tools=tools,
            skill_registry=self._skill_registry,
            build_skill_catalog=lambda exclude: self._build_skill_catalog(exclude=exclude),
            engine=self._engine,
            # 办公室对话里负责人当主 Agent：角色层换成团队负责人，agent 管线随之不再注入子代理指引。
            system_prompt_override=self._system_prompt_override or lead_system_prompt(team_from(state)),
            pipeline_override=self._pipeline_override,
            supports_multimodal=bool(state.get("model_supports_vision")),
            cycle_enabled=self.cycle_enabled(state),
        )
        mode = state.get("chat_mode")
        cycle_enabled = ctx.cycle_enabled

        # --- Layer 1: 模式专属角色基底（角色身份必须随模式解耦）---
        sections: list[str] = await build_mode_base(mode, ctx)
        self._last_resolution_metadata = [
            {
                "pipeline": item.pipeline,
                "slot": item.slot,
                "source": item.source.value,
                "revision": item.revision,
            }
            for item in ctx.resolved_slots
        ]
        if cycle_enabled:
            sections.append(DEFINITION_PROTOCOL)
        elif self.subagent_segmented(state):
            sections.append(f"{DEFINITION_PROTOCOL}\n{SUBAGENT_DEFINITION_NOTE}")

        sections.append(memory_rules_block(tools))

        # 周期管线的 hook 补丁随用户消息 head 的 hooks 键发送。
        if not cycle_enabled:
            sections.extend(patch for patch in state.get("hook_context_patches") or [] if isinstance(patch, str))

        # --- Layer 2: 按会话模式分发到独立管线（prompts/modes/）---
        mode_sections, _ = await build_mode_sections(mode, ctx)
        sections.extend(mode_sections)
        if resolve_pipeline(mode, state, self._pipeline_override) in CYCLE_PIPELINES:  # 面向用户的管线才教画图
            sections.append(get_chart_rules())
            sections.append(get_table_rules())  # 单元格图片：紧跟图表片段，内容固定

        # tools 是本轮可用的全部工具；周期管线里其中的低频工具不 bind，在这里列名字。
        cicd_on = bool(state.get("cicd_conversation"))
        deferred = deferred_tool_names(tools, resident=resident_tools(cicd_on))
        if cycle_enabled:
            sections.append(deferred_tools_block(deferred))
        # 运行环境行放在静态段末尾：机器或默认 shell 一变，只失效它之后的前缀。
        sections.append(ctx.runtime_hint)

        sections.append(focus_block(state.get("focus_system_prompt")))
        sections.append(cicd_block(cicd_on))

        # 远端会话的场景说明**故意不在这里**。它曾经按 `is_remote_surface` 追加成一段，代价是
        # 同一个模型在两个面上的 system prompt 不一样，而 prompt cache 的命中前缀从 system 段
        # 开始算：远端与桌面各养一份缓存，面判定一抖动整条前缀就作废。现在它作为一条固定内容
        # 的消息插在 messages 最前（见 `api.agent.message_builder`），两端 system prompt 一致。

        # --- Layer 3: 当前模型（只用 profile 的名称与上下文长度在本地拼，不再用 profile 的 system_prompt）---
        if self._engine and model_key is not None:
            sections.append(current_model_block(await self._engine.get_model_profile(model_key)))

        # --- 快照段：放在最后，周期内逐字节不变（方案 §3.2、§5.2）---
        # 本轮涉及路径另有规则时，轮初写在用户消息 head 的 instructions 键，轮内刷新写在
        # 触发刷新的工具结果里（`project_instruction_preflight`），都不改 system。
        cycle = ContextCycle.from_payload(state.get("context_cycle")) if cycle_enabled else None
        if cycle is not None:
            sections.append(cycle.snapshot)
        else:
            sections.append(build_system_snapshot(state, root_instructions=cycle_enabled).content)
            sections.append(await mcp_system_section(state, (tool.name for tool in tools)))  # 周期管线在 head 的 mcp 键

        return PromptBuildResult(
            content=join_sections(sections),
            skill_system_chars=ctx.skill_system_chars,
            system_skill_names=frozenset(ctx.system_skill_names),
        )

    async def build(
        self,
        state: AgentState,
        tools: list[BaseTool],
        model_key: str | None = None,
    ) -> str:
        return (await self.build_with_metadata(state, tools, model_key)).content

    async def build_mode_text(self, state: AgentState, tools: list[BaseTool]) -> str:
        """周期管线里一个模式的角色与模式规则（不含安全守则），周期内切换模式时写进 head 的 mode 键。"""
        ctx = ModePromptContext(
            state=state,
            tools=tools,
            skill_registry=self._skill_registry,
            build_skill_catalog=lambda exclude: self._build_skill_catalog(exclude=exclude),
            engine=self._engine,
            system_prompt_override=None,
            supports_multimodal=bool(state.get("model_supports_vision")),
            cycle_enabled=True,
        )
        mode = state.get("chat_mode")
        base = [section for section in await build_mode_base(mode, ctx) if section is not SAFETY_GUARD]
        sections, _ = await build_mode_sections(mode, ctx)
        return join_sections([*base, *sections])

    def cycle_enabled(self, state: AgentState) -> bool:
        """本次 system 是否按上下文周期复用快照段。"""
        if self._system_prompt_override:
            return False
        return resolve_pipeline(state.get("chat_mode"), state, self._pipeline_override) in CYCLE_PIPELINES

    def subagent_segmented(self, state: AgentState) -> bool:
        """独立子代理的任务消息是否分段（delegate 写入了 ``definition_seen``）。"""
        return self._pipeline_override in SUBAGENT_PIPELINES and segmented(state)

    @property
    def last_resolution_metadata(self) -> list[dict[str, str]]:
        return [dict(item) for item in self._last_resolution_metadata]
