"""Build bounded Skill context restored after conversation compaction."""

from __future__ import annotations

from typing import Any

from app.agent.state import InvokedSkillInfo
from app.primitives.messages import BaseMessage, HumanMessage
from app.skills.bundled import render_bundled_manifest
from app.skills.progressive import render_progressive_cover

POST_COMPACT_MAX_TOKENS_PER_SKILL = 5_000
POST_COMPACT_SKILLS_TOKEN_BUDGET = 25_000
TOKEN_CHAR_RATIO = 3


def build_skill_attachments(
    _active_skills: list[str],
    skill_registry: Any,
    invoked_skills: dict[str, InvokedSkillInfo] | None = None,
) -> list[BaseMessage]:
    """压缩后以消息附件恢复已加载 Skill，正文仍不进入 system prompt。"""
    if not skill_registry:
        return []

    invoked = invoked_skills or {}
    parts: list[str] = []
    used_chars = 0
    total_char_budget = POST_COMPACT_SKILLS_TOKEN_BUDGET * TOKEN_CHAR_RATIO
    per_skill_char_budget = POST_COMPACT_MAX_TOKENS_PER_SKILL * TOKEN_CHAR_RATIO

    sorted_invoked = sorted(
        invoked.values(),
        key=lambda skill: skill.get("last_used_at", 0),
        reverse=True,
    )
    for info in sorted_invoked:
        name = info.get("skill_name", "")
        skill = skill_registry.get(name) if name else None
        if skill is None or info.get("is_fork", False) or info.get("fingerprint") != skill.dir_hash:
            continue
        if skill.is_sealed:
            continue
        document = skill_registry.load_progressive_document(name)
        manifest = render_bundled_manifest(skill)
        if document is None:
            body = skill_registry.load_instructions(name)
            cover = manifest + body
        else:
            cover = manifest + render_progressive_cover(
                name,
                document.always_content,
                document.index_content,
            )
        if not cover:
            continue

        skill_parts: list[str] = [cover]
        skill_chars = 0
        remaining = min(per_skill_char_budget, total_char_budget - used_chars)
        if remaining <= 0:
            break
        if len(cover) > remaining:
            marker = "\n[Skill cover truncated after compaction]"
            prefix_chars = max(0, remaining - len(marker))
            cover = (cover[:prefix_chars] + marker)[:remaining]
            skill_parts[0] = cover
            skill_chars = len(cover)
        else:
            skill_chars = len(cover)
            if document is not None:
                for section_id in reversed(info.get("loaded_section_ids", [])):
                    section = document.section_by_id(section_id)
                    if section is None:
                        continue
                    content = section.content
                    if skill_chars + len(content) > remaining:
                        continue
                    skill_parts.append(content)
                    skill_chars += len(content)
        parts.append(f"## Restored Skill: {name}\n" + "\n\n".join(skill_parts))
        used_chars += skill_chars

    if not parts:
        return []
    return [
        HumanMessage(
            content=(
                "<system-reminder>\n"
                "The following previously loaded Skill instructions remain relevant after compaction. "
                "They are message context, not system-prompt content:\n\n" + "\n\n".join(parts) + "\n</system-reminder>"
            )
        )
    ]
