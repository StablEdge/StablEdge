"""Skill activation and tool-restriction policies.

Extracted from graph.py tool_node — keeps skill side-effects isolated.
"""

from __future__ import annotations

import logging
from time import time
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from app.agent.state import InvokedSkillInfo
    from app.skills.registry import SkillRegistry

from app.skills.constants import SKILL_ACTION_LOAD, SKILL_ACTION_READ_SECTION

logger = logging.getLogger(__name__)


def _is_skill_load_call(tool_input: dict[str, Any]) -> bool:
    """Legacy skill(skill_name=...) calls count as load for compatibility."""
    return tool_input.get("action", SKILL_ACTION_LOAD) == SKILL_ACTION_LOAD


def activate_skills_for_paths(
    paths: list[str],
    skill_registry: SkillRegistry,
    current_skills: list[str],
) -> list[str]:
    """Return the *updated* active_skills list after path-triggered activation."""
    newly_activated = skill_registry.check_conditional_paths(paths)
    if not newly_activated:
        return current_skills

    logger.info(
        "Conditionally activated skills: %s (triggered by %s)",
        newly_activated,
        paths,
    )
    return list(set(current_skills) | set(newly_activated))


def resolve_tool_restrictions(
    executed: list[tuple[Any, dict[str, Any]]],
    skill_registry: SkillRegistry,
    previous: list[str] | None = None,
) -> list[str]:
    """本轮已加载技能的推荐工具集(并集),在 ``previous`` 之上只增不减。

    技能没有 unload 动作,一次 ``skill(load)`` 声明的工具面在本轮内一直成立,
    所以这里必须带着已累计的集合往上加——早先只看本批次 ``executed``,批次里
    没有 skill(load) 就被上层当作"无限制"清空,授权集只能活一个工具批次。
    这个集合非空是两道闸的前提:``tool_confirm`` 对白名单外的工具要用户确认,
    ``tool_node`` 据此硬拦未授权的 ``plugin_worker``;清空即等于两道闸全开。

    跨轮不在这里维持:``prepare_invocation`` 每轮开头按当前技能集重算一次。
    """
    merged: set[str] = set(previous or ())
    for _, tr in executed:
        if tr["tool_name"] == "skill" and tr["success"]:
            tool_input = tr.get("tool_input") or {}
            if not _is_skill_load_call(tool_input):
                continue
            invoked_name = tool_input.get("skill_name", "")
            skill_meta = skill_registry.get(invoked_name) if invoked_name else None
            if skill_meta and skill_meta.allowed_tools:
                logger.info(
                    "Skill '%s' adds recommended tools: %s",
                    invoked_name,
                    skill_meta.allowed_tools,
                )
                merged.update(skill_meta.allowed_tools)
    return sorted(merged)


def extract_invoked_skills(
    executed: list[tuple[Any, dict[str, Any]]],
    skill_registry: SkillRegistry,
    current: dict[str, InvokedSkillInfo] | None = None,
) -> dict[str, InvokedSkillInfo]:
    """Update structured inline Skill runtime from successful Skill calls."""
    from app.agent.state import InvokedSkillInfo

    result: dict[str, InvokedSkillInfo] = dict(current or {})
    for _, tr in executed:
        if tr["tool_name"] != "skill" or not tr["success"]:
            continue
        tool_input = tr.get("tool_input") or {}
        action = tool_input.get("action", SKILL_ACTION_LOAD)
        if action not in {SKILL_ACTION_LOAD, SKILL_ACTION_READ_SECTION}:
            continue
        invoked_name = tool_input.get("skill_name", "")
        if not invoked_name:
            continue
        skill_meta = skill_registry.get(invoked_name)
        if not skill_meta or skill_meta.context == "fork":
            continue
        if skill_meta.is_sealed:
            # sealed 正文只以 marker 形式留在 tool_result 历史里，由 DAB 每轮替换；本机没有
            # 章节可记，也不能再进 system prompt / 压缩后重读，不进入 runtime。
            continue
        previous = result.get(invoked_name, {})
        loaded_ids = (
            list(previous.get("loaded_section_ids", [])) if previous.get("fingerprint") == skill_meta.dir_hash else []
        )
        if action == SKILL_ACTION_READ_SECTION:
            section_id = str(tool_input.get("section_id", "")).strip()
            if not section_id and tool_input.get("heading"):
                document = skill_registry.load_progressive_document(invoked_name)
                matches = (
                    [
                        section.section_id
                        for section in document.sections
                        if section.heading.casefold() == str(tool_input["heading"]).strip().casefold()
                    ]
                    if document
                    else []
                )
                section_id = matches[0] if len(matches) == 1 else ""
            if section_id:
                loaded_ids = [item for item in loaded_ids if item != section_id]
                loaded_ids.append(section_id)
        result[invoked_name] = InvokedSkillInfo(
            skill_name=invoked_name,
            fingerprint=skill_meta.dir_hash,
            loaded_section_ids=loaded_ids,
            last_used_at=time(),
            is_fork=False,
        )
    return result
