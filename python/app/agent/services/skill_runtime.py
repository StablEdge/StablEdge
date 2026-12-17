"""Validation and wire serialization for cross-request Skill runtime state."""

from __future__ import annotations

import logging
from collections.abc import Iterable
from typing import TYPE_CHECKING

from app.agent.state import InvokedSkillInfo
from app.primitives.messages import HumanMessage

if TYPE_CHECKING:
    from app.api.agent.contracts import SkillRuntimeStateItem
    from app.skills.registry import SkillRegistry

logger = logging.getLogger(__name__)


def preheat_skills(
    messages: list,
    current_active: list[str],
    skill_registry: SkillRegistry | None,
) -> list[str]:
    """Match the latest user turn for observability without injecting Skill bodies."""
    if not skill_registry:
        return current_active
    last_user_text = ""
    for message in reversed(messages):
        if isinstance(message, HumanMessage):
            last_user_text = message.content if isinstance(message.content, str) else str(message.content)
            break
    if not last_user_text:
        return current_active
    matched = skill_registry.match_by_message(last_user_text)
    new_names = [skill.name for skill in matched if skill.name not in current_active]
    if new_names:
        logger.info("Skill preheat matched (catalog only, not injecting bodies): %s", new_names)
    return current_active


def validate_skill_runtime(
    items: Iterable[SkillRuntimeStateItem] | None,
    registry: SkillRegistry,
) -> dict[str, InvokedSkillInfo]:
    """Rebuild runtime from registry truth; client content is never accepted."""
    validated: dict[str, InvokedSkillInfo] = {}
    for item in items or []:
        skill = registry.get(item.skill_name)
        if skill is None or not skill.enabled or skill.context == "fork":
            continue
        if skill.is_sealed:
            # 旧客户端状态里可能残留 sealed 条目（fingerprint 为空恰好与无 dir_hash 相等）：
            # 本机没有正文，直接丢弃，避免 load_progressive_document 抛 SealedSkillLocalAccessError。
            continue
        if item.fingerprint != skill.dir_hash:
            continue
        loaded_ids: list[str] = []
        document = registry.load_progressive_document(skill.name)
        if document is not None:
            valid_ids = {section.section_id for section in document.sections}
            for section_id in item.loaded_section_ids:
                if section_id in valid_ids and section_id not in loaded_ids:
                    loaded_ids.append(section_id)
        validated[skill.name] = InvokedSkillInfo(
            skill_name=skill.name,
            fingerprint=skill.dir_hash,
            loaded_section_ids=loaded_ids,
            last_used_at=max(0.0, item.last_used_at),
            is_fork=False,
        )
    return validated


def skill_runtime_payload(runtime: dict[str, InvokedSkillInfo] | None) -> list[dict[str, object]]:
    """Return stable, content-free wire items ordered by recent use."""
    values = sorted(
        (item for item in (runtime or {}).values() if not item.get("is_fork", False)),
        key=lambda item: float(item.get("last_used_at", 0)),
        reverse=True,
    )
    return [
        {
            "skill_name": item.get("skill_name", ""),
            "fingerprint": item.get("fingerprint", ""),
            "loaded_section_ids": list(item.get("loaded_section_ids", [])),
            "last_used_at": float(item.get("last_used_at", 0)),
        }
        for item in values
        if item.get("skill_name")
    ]
