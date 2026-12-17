"""Agent 模式(缺省)的 system prompt Layer-2 管线。

全量工具的 ReAct 执行模式:注入 shell runtime/文件写盘规则,并按工具面注入浏览器、
子代理、todo、复杂度路由与技能检索提示。工具能力由 function-calling schema 承载,
system prompt 只保留跨工具策略与必要运行期上下文。

段落的注入条件只允许取自会话级、变化可预测的输入——工具面、scope、已激活技能、
插件绑定、配置。**不得取自本轮用户消息**:system prompt 是 prompt cache 前缀的
第 0 字节,又对整段历史生效,拿最易变的输入去决定它会同时踩两个坑——

- 缓存:同一段内容跟着用户措辞开合(实测同一份 system 哈希消失后又原样回归),
  每摆一次就作废整个前缀;用户提问本该只是前缀末尾的追加,代价近乎为零。
- 语义:第 N 轮的措辞会追溯改写第 1..N-1 轮所依据的规则。多轮执行任务中间夹一句
  提问,浏览器规则、子代理复用策略就会当场消失,而那正是最需要它们的时候。

同理见 ``runtime_hint`` 里"禁止注入当前时间"的同源约束。运行环境行不在段落里：写进
``ctx.runtime_hint``，由 PromptBuilder 放到静态段末尾（延迟工具之后）。
"""

from __future__ import annotations

import html
import json

from app.agent.prompts.agent_guides import (
    COMPLEXITY_ROUTING_GUIDE,
    LITE_TODO_BASE_GUIDE,
    OFFICE_VERSION_GUIDE,
    TODO_TOOL_GUIDE,
    deliverables_block,
    skills_block,
)
from app.agent.prompts.browser_rules import get_browser_rules
from app.agent.prompts.context_reference_rules import get_context_reference_rules
from app.agent.prompts.core import ROLE_PROMPT, SUBAGENT_GUIDE, SUPERVISOR_ADDON
from app.agent.prompts.definition_providers import path_activated_skills
from app.agent.prompts.file_rules import get_file_rules
from app.agent.prompts.modes import ModePromptContext, ModeSections
from app.agent.prompts.recall_rules import get_recall_rules
from app.agent.prompts.runtime_hint import WORKSPACE_KIND_SSH, get_local_runtime_hint_async
from app.agent.prompts.scope_hint import get_cached_scope
from app.agent.prompts.shell_runtime_rules import get_shell_runtime_rules
from app.agent.prompts.skill_prompt_constants import (
    OTHER_TOOLS_SENTENCE,
    RECOMMENDED_TOOLS_SENTENCE,
    skill_load_line,
)
from app.agent.prompts.web_research_rules import get_web_research_rules
from app.agent.services.tool_protocol import render_tool_allowlist_name
from app.skills.constants import SKILL_INSTALL_TOOL_NAME
from app.tools.delegate_constants import SUBAGENT_TOOL_NAME

OFFICE_VERSION_TOOL_NAME = "office"
ARTIFACT_TOOL_NAME = "artifact_report"
TODO_TOOL_NAME = "todo_write"
ASK_USER_TOOL_NAME = "ask_user"
BUILTIN_ROLE_PROMPT = ROLE_PROMPT
#: 英文正文在 ``agent_guides``；这里同名导出，沿用既有引用。
__all__ = [
    "BUILTIN_ROLE_PROMPT",
    "COMPLEXITY_ROUTING_GUIDE",
    "LITE_TODO_BASE_GUIDE",
    "OFFICE_VERSION_GUIDE",
    "TODO_TOOL_GUIDE",
    "build_sections",
    "deliverables_section",
    "mid_turn_tool_permission_hint",
    "skills_section",
]


def _tool_permission_hint(skill_allowed: list[str]) -> str:
    tool_list = ", ".join(sorted(render_tool_allowlist_name(name) for name in skill_allowed))
    return (
        f"<tool_permission_hint>\n"
        f"{RECOMMENDED_TOOLS_SENTENCE.format(tools=tool_list)}\n"
        f"{OTHER_TOOLS_SENTENCE}\n"
        f"</tool_permission_hint>"
    )


def mid_turn_tool_permission_hint(ctx: ModePromptContext) -> str:
    """轮初的推荐工具随用户消息 head 的 skills 键发送；这里只补轮内技能带来的变化。

    周期管线不补：轮内加载技能时，推荐工具已写在 `skill(load)` 的结果里，改 system 会让缓存前缀断开。
    """
    if ctx.cycle_enabled:
        return ""
    allowed = ctx.state.get("skill_allowed_tools") or []
    turn_start = ctx.state.get("turn_skill_allowed_tools")
    if not allowed or (turn_start is not None and set(allowed) == set(turn_start)):
        return ""
    return _tool_permission_hint(allowed)


def _tool_names(ctx: ModePromptContext) -> set[str]:
    return {tool.name for tool in ctx.tools}


def _skill_sections(ctx: ModePromptContext) -> ModeSections:
    """只提示路径激活的 Skill；正文始终留在 skill tool 的消息结果中。"""
    sections: list[str] = []
    if not ctx.skill_registry:
        return sections, set()

    # 用户 # 点名会作为当前 HumanMessage 的结构化指引发送，已加载正文则保留在
    # skill tool_result 历史中；两者都不得重流入 system prompt。active_skills
    # 还包含这两类名称，因此这里只保留真正由路径条件激活、尚未加载的条目。
    # 周期管线的路径激活技能写在 head 的 skills 键，轮内新激活的写在触发它的工具结果末尾。
    path_activated_names = (
        []
        if ctx.cycle_enabled
        else path_activated_skills(
            ctx.skill_registry,
            ctx.state.get("active_skills") or [],
            explicit=ctx.state.get("explicit_skills") or [],
            invoked=(ctx.state.get("invoked_skills") or {}).keys(),
        )
    )
    if path_activated_names:
        lines = []
        for skill_name in path_activated_names:
            display_name = html.escape(skill_name)
            argument = html.escape(json.dumps(skill_name, ensure_ascii=False), quote=False)
            lines.append(skill_load_line(display_name, argument))
        sections.append("<path_activated_skills>\n" + "\n".join(lines) + "\n</path_activated_skills>")
    return sections, set()


def skills_section(ctx: ModePromptContext) -> str:
    """``<skills>``：有已启用技能时写检索句，有 skill_install 与技能目录时写编写句。"""
    from app.config import config as _cfg

    catalog = ctx.build_skill_catalog(set()) if ctx.skill_registry else ""
    authoring = bool(_cfg.skills_dir) and SKILL_INSTALL_TOOL_NAME in _tool_names(ctx)
    return skills_block(catalog, authoring=authoring)


def deliverables_section(ctx: ModePromptContext, *, todo: bool, office: bool = True) -> str:
    """``<deliverables>``：产出物登记、office 版本点、todo 清单，各按工具面开合。"""
    names = _tool_names(ctx)
    return deliverables_block(
        artifact=ARTIFACT_TOOL_NAME in names,
        office=office and OFFICE_VERSION_TOOL_NAME in names,
        todo=todo and TODO_TOOL_NAME in names,
    )


async def build_sections(ctx: ModePromptContext) -> ModeSections:
    from app.agent.prompts.plugin_binding import build_plugin_binding_section
    from app.config import config as _cfg

    if (ctx.system_prompt_override or "").startswith("Follow the skill instructions below exactly.\n\n"):
        # Fork graphs get the dedicated override as their role prompt.  Main
        # agent file/shell/skill/delegation guidance would misrepresent the
        # isolated tool surface and can accidentally encourage escape attempts.
        return [], set()

    # 工具清单不再写进 system prompt：完整能力由请求体的 `tools` 数组
    # （function-calling schema）承载；在 system 里再列一遍工具描述属于
    # 重复发送，只会推高 input token。
    names = _tool_names(ctx)
    scope_info = await get_cached_scope()
    remote_workspace = scope_info.get("workspace_kind") == WORKSPACE_KIND_SSH
    sections: list[str] = [
        get_shell_runtime_rules(remote_workspace=remote_workspace),
        get_file_rules(conversations_dir=_cfg.conversations_dir, supports_multimodal=ctx.supports_multimodal),
        get_context_reference_rules(),
    ]

    if names & {"fetch_page", "web_search"}:
        sections.append(get_web_research_rules())
    if "conversation" in names:
        sections.append(get_recall_rules())
    if "browser" in names:
        sections.append(get_browser_rules(supports_multimodal=ctx.supports_multimodal))
    if ctx.state.get("force_supervisor"):
        sections.append(SUPERVISOR_ADDON)

    skill_sections, sent_delta = _skill_sections(ctx)
    sections.extend(skill_sections)
    sections.append(skills_section(ctx))
    sections.append(deliverables_section(ctx, todo=True))
    sections.append(mid_turn_tool_permission_hint(ctx))

    if SUBAGENT_TOOL_NAME in names and not ctx.system_prompt_override:
        sections.append(SUBAGENT_GUIDE)
    if TODO_TOOL_NAME in names and _cfg.lite_granular_todos_enabled:
        sections.append(TODO_TOOL_GUIDE)
        if ASK_USER_TOOL_NAME in names:
            sections.append(COMPLEXITY_ROUTING_GUIDE)

    ctx.runtime_hint = await get_local_runtime_hint_async()
    sections.append(build_plugin_binding_section(ctx))
    return sections, sent_delta
