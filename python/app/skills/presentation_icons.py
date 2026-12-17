"""技能图标的定位、校验与内联（data URI）。

只接受技能目录内的 svg / png，且不超过 :data:`ICON_MAX_BYTES`；svg 先净化再内联。
任一校验失败只记警告并返回 ``None``，由调用方回退到下一层或默认图标。
"""

from __future__ import annotations

import base64
import logging
from pathlib import Path, PurePosixPath

from app.skills.presentation_constants import (
    DATA_URI_TEMPLATE,
    ICON_EXT_PNG,
    ICON_EXT_SVG,
    ICON_MAX_BYTES,
    ICON_MIME_BY_EXT,
    PNG_SIGNATURE,
    SKILL_ICON_REJECTED,
)
from app.skills.svg_sanitize import SvgRejectedError, sanitize_svg

_LOGGER = logging.getLogger(__name__)
_HOME_PREFIX = "~"
_DRIVE_MARK = ":"


def _reject(skill_dir: Path, raw: str, reason: str) -> None:
    _LOGGER.warning("Skill icon %r in %s ignored: %s (code=%s)", raw, skill_dir, reason, SKILL_ICON_REJECTED)


def resolve_icon_path(skill_dir: Path, raw: str) -> Path | None:
    """把 yaml 里的相对图标路径解析到技能目录内；越界、不存在、类型不对都返回 None。"""
    text = raw.strip().replace("\\", "/")
    if not text:
        return None
    candidate = PurePosixPath(text)
    if not candidate.parts:
        _reject(skill_dir, raw, "不是有效的图标路径")
        return None
    if candidate.is_absolute() or text.startswith(_HOME_PREFIX) or _DRIVE_MARK in candidate.parts[0]:
        _reject(skill_dir, raw, "不是技能目录内的相对路径")
        return None
    root = skill_dir.resolve()
    resolved = (root / candidate).resolve()
    if not resolved.is_relative_to(root):
        _reject(skill_dir, raw, "路径越出技能目录")
        return None
    if resolved.suffix.lower() not in ICON_MIME_BY_EXT:
        _reject(skill_dir, raw, "只接受 svg / png")
        return None
    if not resolved.is_file():
        _reject(skill_dir, raw, "文件不存在")
        return None
    return resolved


def load_icon_data_uri(skill_dir: Path, raw: str) -> str | None:
    """读取并校验图标，返回 ``data:<mime>;base64,...``；不可用时返回 None。"""
    path = resolve_icon_path(skill_dir, raw)
    if path is None:
        return None
    try:
        if path.stat().st_size > ICON_MAX_BYTES:
            _reject(skill_dir, raw, f"超过 {ICON_MAX_BYTES} 字节上限")
            return None
        data = path.read_bytes()
    except OSError as exc:
        _reject(skill_dir, raw, f"读取失败: {exc}")
        return None
    ext = path.suffix.lower()
    if ext == ICON_EXT_PNG and not data.startswith(PNG_SIGNATURE):
        _reject(skill_dir, raw, "不是 PNG 文件")
        return None
    if ext == ICON_EXT_SVG:
        try:
            data = sanitize_svg(data)
        except SvgRejectedError as exc:
            _reject(skill_dir, raw, str(exc))
            return None
    payload = base64.b64encode(data).decode("ascii")
    return DATA_URI_TEMPLATE.format(mime=ICON_MIME_BY_EXT[ext], payload=payload)
