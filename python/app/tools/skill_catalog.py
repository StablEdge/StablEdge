"""Catalog rendering and variable substitution for the Skill tool."""

from __future__ import annotations

import re
import shlex

from app.skills.constants import (
    DEFAULT_SKILL_SEARCH_TOP_K,
    SKILL_LIST_DESC_MAX_CHARS,
    SKILL_LIST_PAGE_SIZE,
    SKILL_SEARCH_EMPTY_QUERY_ERROR,
)
from app.skills.registry import SkillRegistry

_VAR_RE = re.compile(r"\$\{(\w+)\}")
_POS_RE = re.compile(r"\$(\d+)")


def _enterprise_tag(skill) -> str:
    """sealed 企业条目在目录里带出 skill_uuid，模型可用它绕开与本地 Skill 的同名冲突。"""
    if not skill.is_sealed:
        return ""
    return f" [enterprise sealed] skill_uuid={skill.skill_uuid}"


def render_search(registry: SkillRegistry, query: str | None, top_k: int) -> str:
    if not query or not query.strip():
        return SKILL_SEARCH_EMPTY_QUERY_ERROR
    if not registry.has_search_tokens(query):
        return render_list(registry, 1)
    matches = registry.search_skills(query, top_k=top_k)
    if not matches:
        return "No matching skills found. Use action='list' to browse all installed skills."
    lines = [
        "Matching skills. Call skill(action_name=..., action='load', skill_name='<name>') to read its instructions:"
    ]
    for skill in matches:
        allowed = f" allowed_tools={', '.join(skill.allowed_tools)}" if skill.allowed_tools else ""
        paths = f" paths={', '.join(skill.paths)}" if skill.paths else ""
        lines.append(f"- {skill.name}: {skill.description}{allowed}{paths}{_enterprise_tag(skill)}")
    return "\n".join(lines)


def render_list(registry: SkillRegistry, page: int) -> str:
    skills = sorted(registry.list_enabled(), key=lambda skill: skill.name)
    total = len(skills)
    if total == 0:
        return "No skills installed."
    pages = (total + SKILL_LIST_PAGE_SIZE - 1) // SKILL_LIST_PAGE_SIZE
    page = min(max(1, page), pages)
    start = (page - 1) * SKILL_LIST_PAGE_SIZE
    chunk = skills[start : start + SKILL_LIST_PAGE_SIZE]
    lines = [
        f"Installed skills: {total} total (page {page}/{pages}, "
        f"showing {start + 1}-{start + len(chunk)}). "
        "Call skill(action_name=..., action='load', skill_name='<name>') "
        "to read its instructions:"
    ]
    for skill in chunk:
        description = " ".join(skill.description.split())
        if len(description) > SKILL_LIST_DESC_MAX_CHARS:
            description = description[:SKILL_LIST_DESC_MAX_CHARS] + "…"
        lines.append(f"- {skill.name}: {description}{_enterprise_tag(skill)}")
    if page < pages:
        lines.append(f"More available: call skill(action_name=..., action='list', page={page + 1}) for the next page.")
    return "\n".join(lines)


def substitute_variables(
    body: str,
    source_path: str,
    args: str | None,
    *,
    session_id: str,
    workspace: str,
    user_name: str,
) -> str:
    from pathlib import Path

    from app.config import config

    skills_dir = config.skills_dir
    skills_user_dir = str(Path(skills_dir) / "user") if skills_dir else ""
    values = {
        "SKILL_DIR": source_path,
        "SKILLS_USER_DIR": skills_user_dir,
        "SESSION_ID": session_id,
        "WORKSPACE": workspace,
        "USER_NAME": user_name,
    }
    body = _VAR_RE.sub(lambda match: values.get(match.group(1), match.group(0)), body)
    if not args:
        return body
    try:
        parts = shlex.split(args)
    except ValueError:
        parts = args.split()

    def replace_positional(match: re.Match[str]) -> str:
        index = int(match.group(1))
        return parts[index - 1] if 1 <= index <= len(parts) else match.group(0)

    return _POS_RE.sub(replace_positional, body)


__all__ = [
    "DEFAULT_SKILL_SEARCH_TOP_K",
    "render_list",
    "render_search",
    "substitute_variables",
]
