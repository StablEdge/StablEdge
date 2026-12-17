"""Progressive Skill frontmatter and fenced-Markdown section parsing."""

from __future__ import annotations

import re
from pathlib import Path, PurePosixPath
from typing import Any

from app.skills.registry import (
    ProgressiveDocument,
    ProgressiveSpec,
    SkillResource,
    SkillSection,
)

SECTION_HEADING_RE = re.compile(
    r"^(?P<marks>##|###)\s+(?P<title>.+?)(?:\s+\{#(?P<id>[A-Za-z0-9][A-Za-z0-9_.-]*)\})\s*$"
)
FENCE_RE = re.compile(r"^\s*(```+|~~~+)")
RESOURCE_ROLES = frozenset({"reference", "executable", "template", "asset"})


def render_progressive_cover(skill_name: str, always_content: str, index_content: str) -> str:
    """Render the stable L2 cover without ordinary section bodies."""
    usage = (
        f"Use `skill(action='read_section', skill_name='{skill_name}', "
        "section_id='<id>', action_name='读取技能章节')` only for the section "
        "needed by the current task."
    )
    parts = [usage]
    if always_content:
        parts.append(always_content)
    parts.append(index_content)
    return "\n\n".join(parts)


def _safe_resource_path(raw: str) -> bool:
    candidate = PurePosixPath(raw.replace("\\", "/"))
    return bool(raw) and not candidate.is_absolute() and ".." not in candidate.parts and ":" not in candidate.parts[0]


def parse_progressive_spec(meta: dict[str, Any]) -> tuple[ProgressiveSpec | None, list[str]]:
    """Parse optional Progressive metadata without breaking legacy Skills."""
    if "progressive" not in meta:
        return None, []
    errors: list[str] = []
    raw_progressive = meta.get("progressive")
    if not isinstance(raw_progressive, dict):
        return None, ["progressive must be a mapping"]

    raw_always = raw_progressive.get("always", [])
    if not isinstance(raw_always, list) or not all(isinstance(item, str) and item.strip() for item in raw_always):
        errors.append("progressive.always must be a list of section IDs")
        always: list[str] = []
    else:
        always = [item.strip() for item in raw_always]
        if len(always) != len(set(always)):
            errors.append("progressive.always contains duplicate section IDs")

    resources: list[SkillResource] = []
    raw_resources = meta.get("resources", [])
    if not isinstance(raw_resources, list):
        errors.append("resources must be a list")
    else:
        seen_paths: set[str] = set()
        for index, item in enumerate(raw_resources):
            if not isinstance(item, dict):
                errors.append(f"resources[{index}] must be a mapping")
                continue
            path = str(item.get("path", "")).strip().replace("\\", "/")
            role = str(item.get("role", "")).strip()
            if not _safe_resource_path(path):
                errors.append(f"resources[{index}].path is unsafe")
                continue
            if role not in RESOURCE_ROLES:
                errors.append(f"resources[{index}].role is invalid")
                continue
            if path == "SKILL.md":
                errors.append("SKILL.md cannot be declared as a resource")
                continue
            if path in seen_paths:
                errors.append(f"resource path is duplicated: {path}")
                continue
            seen_paths.add(path)
            resources.append(SkillResource(path=path, role=role))

    return ProgressiveSpec(always=always, resources=resources), errors


def _heading_positions(body: str) -> tuple[list[tuple[int, int, str, str]], list[str]]:
    lines = body.splitlines()
    positions: list[tuple[int, int, str, str]] = []
    errors: list[str] = []
    fence: str | None = None
    seen_ids: set[str] = set()
    for index, line in enumerate(lines):
        fence_match = FENCE_RE.match(line)
        if fence_match:
            marker = fence_match.group(1)[0]
            if fence is None:
                fence = marker
            elif fence == marker:
                fence = None
            continue
        if fence is not None or not line.startswith(("## ", "### ")):
            continue
        match = SECTION_HEADING_RE.match(line)
        if not match:
            errors.append(f"line {index + 1}: Progressive headings require a stable {{#section-id}}")
            continue
        section_id = match.group("id")
        if section_id in seen_ids:
            errors.append(f"duplicate section ID: {section_id}")
            continue
        seen_ids.add(section_id)
        positions.append((index, len(match.group("marks")), match.group("title").strip(), section_id))
    return positions, errors


def build_progressive_document(
    body: str,
    spec: ProgressiveSpec,
    fingerprint: str,
    skill_root: Path | None,
) -> tuple[ProgressiveDocument | None, list[str]]:
    """Build section slices, Always cover and automatic index."""
    positions, errors = _heading_positions(body)
    lines = body.splitlines()
    sections: list[SkillSection] = []
    for position_index, (start, level, heading, section_id) in enumerate(positions):
        end = len(lines)
        for next_start, next_level, _, _ in positions[position_index + 1 :]:
            if next_level <= level:
                end = next_start
                break
        sections.append(
            SkillSection(
                section_id=section_id,
                heading=heading,
                level=level,
                content="\n".join(lines[start:end]).strip(),
                start_line=start + 1,
            )
        )

    section_ids = {section.section_id for section in sections}
    for section_id in spec.always:
        if section_id not in section_ids:
            errors.append(f"progressive.always references unknown section ID: {section_id}")
    if not sections:
        errors.append("Progressive Skill has no indexed sections")

    if spec.resources:
        if skill_root is None:
            errors.append("Progressive resources require a Skill directory")
        else:
            root = skill_root.resolve()
            for resource in spec.resources:
                resolved = (root / resource.path).resolve()
                if not resolved.is_relative_to(root) or not resolved.is_file():
                    errors.append(f"declared resource does not exist: {resource.path}")

    if errors:
        return None, errors
    by_id = {section.section_id: section for section in sections}
    always_content = "\n\n".join(by_id[section_id].content for section_id in spec.always)
    index_lines = ["## 可按需读取的章节"]
    for section in sections:
        prefix = "  - " if section.level == 3 else "- "
        index_lines.append(f"{prefix}`{section.section_id}` — {section.heading}")
    return (
        ProgressiveDocument(
            fingerprint=fingerprint,
            always_content=always_content,
            index_content="\n".join(index_lines),
            sections=sections,
            resources=spec.resources,
        ),
        [],
    )
