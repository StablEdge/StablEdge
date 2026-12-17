"""负责人与成员共用的 Layer-2 管线：只拼与身份无关、可复用的规则段。

第 1 层的身份由 ``lead_system_prompt`` / ``member_system_prompt`` 给出，这里不再带任何单 agent 段落：
子代理指引、todo 与复杂度路由、对话回溯、监督附加、插件绑定都不进团队。
规则段直接调用 agent 管线已有的函数，不复制、不改写；注入条件只看工具面、档位与作用域，
不看本轮用户消息，与 ``agent_mode`` 的缓存约束一致。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.prompts.browser_rules import get_browser_rules
from app.agent.prompts.context_reference_rules import get_context_reference_rules
from app.agent.prompts.file_rules import get_file_rules, get_read_rules
from app.agent.prompts.modes import ModePromptContext, ModeSections
from app.agent.prompts.modes.agent_mode import (
    _skill_sections,
    deliverables_section,
    skills_section,
)
from app.agent.prompts.runtime_hint import WORKSPACE_KIND_SSH, get_runtime_hint_async
from app.agent.prompts.scope_hint import get_cached_scope, get_scope_hint
from app.agent.prompts.shell_runtime_rules import get_shell_runtime_rules
from app.agent.prompts.web_research_rules import get_web_research_rules
from app.agent.team.constants import CAPABILITY_OPERABLE
from app.agent.team.policy import team_from
from app.agent.team.role_memory import role_memory_block
from app.agent.team.workspace_notes import lead_note
from app.skills.constants import SKILL_INSTALL_TOOL_NAME

#: 团队始终带着第 1 层正文（``system_prompt_override``），不走 DB 模板与内置身份。
BUILTIN_ROLE_PROMPT = ""


def team_capability(state: Mapping[str, Any]) -> str:
    """负责人取团队快照里的档位，成员取子图 state 里的档位。"""
    team = team_from(state)
    if team is not None:
        return str((team.get("lead") or {}).get("capability") or "")
    return str(state.get("subagent_capability") or "")


async def build_sections(ctx: ModePromptContext) -> ModeSections:
    from app.config import config

    names = {tool.name for tool in ctx.tools}
    operable = team_capability(ctx.state) == CAPABILITY_OPERABLE
    sections: list[str] = []
    memory = await role_memory_block(ctx.state)
    if memory:
        sections.append(memory)

    if "terminal" in names:
        scope_info = await get_cached_scope()
        remote = scope_info.get("workspace_kind") == WORKSPACE_KIND_SSH
        sections.append(get_shell_runtime_rules(remote_workspace=remote))
    if operable:
        sections.append(
            get_file_rules(conversations_dir=config.conversations_dir, supports_multimodal=ctx.supports_multimodal)
        )
    else:
        sections.append(get_read_rules(supports_multimodal=ctx.supports_multimodal))
    sections.append(get_context_reference_rules())

    if names & {"fetch_page", "web_search"}:
        sections.append(get_web_research_rules())
    if "browser" in names:
        sections.append(get_browser_rules(supports_multimodal=ctx.supports_multimodal))
    if "skill" in names:
        sections.extend(_skill_sections(ctx)[0])
        sections.append(skills_section(ctx))
    elif config.skills_dir and SKILL_INSTALL_TOOL_NAME in names:
        sections.append(skills_section(ctx))
    sections.append(deliverables_section(ctx, todo=False))

    sections.append(await get_scope_hint())
    note = lead_note(team_from(ctx.state))
    if note:
        sections.append(note)
    sections.append(await get_runtime_hint_async())
    return sections, set()
