"""Level-3 Skill resource actions kept outside the Skill tool dispatcher."""

from __future__ import annotations

import logging
from pathlib import Path

from app.skills.bundled import (
    BundledFileError,
    list_bundled_page,
    read_bundled_bytes,
    read_bundled_text,
    resolve_bundled_file,
)
from app.skills.constants import (
    SKILL_ACTION_LIST_FILES,
    SKILL_COPY_MAX_BYTES,
    SKILL_FILE_MISSING_NAME_ERROR,
    SKILL_FILE_MISSING_PATH_ERROR,
    SKILL_PROGRESSIVE_SKILL_MD_READ_ERROR,
)
from app.skills.encryption_marker import MarkerBuildError, build_marker
from app.skills.registry import (
    SEALED_LOCAL_BODY_FORBIDDEN,
    SkillMetadata,
    SkillRegistry,
)
from app.tools.read_render import SKILL_BINARY_HINT, SKILL_LOCATE_HINT, render_read_output

logger = logging.getLogger(__name__)


def lookup_skill(
    registry: SkillRegistry,
    skill_name: str | None,
    skill_uuid: str | None = None,
) -> SkillMetadata | str:
    """定位技能（含 sealed 条目）；调用方自行决定 sealed 分支走 marker 还是拒绝。"""
    if not skill_name and not skill_uuid:
        return SKILL_FILE_MISSING_NAME_ERROR
    skill = registry.resolve(skill_name, skill_uuid)
    if skill is None:
        available = [item.name for item in registry.list_enabled()]
        wanted = skill_name or skill_uuid
        return f"Unknown skill: '{wanted}'. Available skills: {', '.join(available) or '(none)'}"
    return skill


def sealed_local_body_rejection(skill: SkillMetadata, action: str) -> str:
    return (
        f"{SEALED_LOCAL_BODY_FORBIDDEN}: Skill '{skill.name}' 是企业加密 Skill，正文与文件由服务端提供，"
        f"action='{action}' 不能在本机读取或复制。"
    )


def sealed_marker_or_error(
    skill: SkillMetadata,
    action: str,
    *,
    section_id: str | None = None,
    relative_path: str | None = None,
    offset: int = 0,
    limit: int = 0,
    page: int = 1,
) -> str:
    """sealed 条目的 `load/read_section/list_files/read_file`：返回 DAB 替换用 marker。"""
    from app.runtime.context import current_tool_call_id

    try:
        return build_marker(
            skill_uuid=skill.skill_uuid,
            version_uuid=skill.version_uuid,
            action=action,
            tool_call_id=current_tool_call_id.get(),
            section_id=section_id,
            relative_path=relative_path,
            offset=offset,
            limit=limit,
            page=page,
        )
    except MarkerBuildError as exc:
        return f"Error: {exc}"


def _render_file_list(skill: SkillMetadata, page: int) -> str:
    result = list_bundled_page(skill, page=page)
    entries = result.entries
    if not entries:
        return f"技能 '{skill.name}' 的第 {result.page} 页没有附带文件。"
    lines = [
        f"技能 '{skill.name}' 的附带文件（路径相对该技能目录，用 "
        f"skill(action='read_file', skill_name='{skill.name}', path='<path>', "
        "action_name='读取技能文件') 读取；"
        "仅允许复制的资源可用 action='copy_file' 复制到工作区）："
    ]
    lines.extend(
        f"- {entry.path} ({entry.size} bytes)" + (f" [{entry.role}]" if entry.role else "") for entry in entries
    )
    if result.truncated:
        lines.append(f"- …本页已截断；继续读取 page={result.page + 1}。")
    return "\n".join(lines)


def _render_file_read(
    skill: SkillMetadata,
    requested: str,
    resolved: Path,
    offset: int,
    limit: int,
) -> str:
    lines = read_bundled_text(resolved).split("\n")
    start = max(0, offset)
    end = start + limit if limit > 0 else len(lines)
    rendered = render_read_output(
        lines[start:end],
        start,
        len(lines),
        locate_hint=SKILL_LOCATE_HINT,
        binary_hint=SKILL_BINARY_HINT,
    )
    return f"## Skill file: {skill.name}/{requested}\n\n{rendered}"


def local_file_action(
    registry: SkillRegistry,
    action: str,
    skill_name: str | None,
    path: str | None,
    offset: int = 0,
    limit: int = 0,
    page: int = 1,
    skill_uuid: str | None = None,
) -> str:
    skill = lookup_skill(registry, skill_name, skill_uuid)
    if isinstance(skill, str):
        return skill
    if skill.is_sealed:
        if action == SKILL_ACTION_LIST_FILES:
            return sealed_marker_or_error(skill, action, page=page)
        if not path:
            return SKILL_FILE_MISSING_PATH_ERROR
        return sealed_marker_or_error(skill, action, relative_path=path, offset=offset, limit=limit)
    try:
        if action == SKILL_ACTION_LIST_FILES:
            return _render_file_list(skill, page)
        if not path:
            return SKILL_FILE_MISSING_PATH_ERROR
        if skill.progressive and path.replace("\\", "/").strip() == "SKILL.md":
            return SKILL_PROGRESSIVE_SKILL_MD_READ_ERROR
        return _render_file_read(skill, path, resolve_bundled_file(skill, path), offset, limit)
    except BundledFileError as exc:
        return f"Error: {exc}"


async def copy_file(
    registry: SkillRegistry,
    skill_name: str | None,
    path: str | None,
    dest: str | None,
    skill_uuid: str | None = None,
) -> str:
    from app.config import config
    from app.runtime.context import current_thread_id
    from app.security_proxy import RustSecurityProxy

    skill = lookup_skill(registry, skill_name, skill_uuid)
    if isinstance(skill, str):
        return skill
    if skill.is_sealed:
        return sealed_local_body_rejection(skill, "copy_file")
    if not path:
        return SKILL_FILE_MISSING_PATH_ERROR
    normalized_path = path.strip().replace("\\", "/")
    if skill.progressive is None:
        logger.warning("Legacy Skill copy_file is deprecated skill=%s path_len=%d", skill.name, len(normalized_path))
    try:
        resolved = resolve_bundled_file(skill, normalized_path)
        size = resolved.stat().st_size
        if size > SKILL_COPY_MAX_BYTES:
            return f"Error: '{path}' 有 {size} 字节，超过 {SKILL_COPY_MAX_BYTES} 字节上限，不能复制到工作区。"
        data = read_bundled_bytes(resolved)
    except BundledFileError as exc:
        return f"Error: {exc}"

    target = (dest or path).strip().replace("\\", "/")
    try:
        await RustSecurityProxy(config.rust_security_url).file_write_bytes(
            target,
            data,
            thread_id=current_thread_id.get(),
        )
    except Exception as exc:
        logger.warning("skill copy_file failed skill=%s path_len=%d: %s", skill.name, len(target), exc)
        return f"Error copying '{path}' to '{target}': {exc}"
    logger.info("SkillTool copied bundled file skill=%s bytes=%d", skill.name, size)
    return f"已把技能 '{skill.name}' 的 {path} 复制到工作区 {target}（{size} bytes）。"
