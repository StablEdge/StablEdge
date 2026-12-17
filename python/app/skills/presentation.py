"""技能展示元数据：解析 ``agents/stabledge.yaml``，按界面语言选择显示名 / 简介 / 图标。

字段按以下顺序取值，取到为止（每个字段独立回退）：

1. ``stabledge.yaml`` 的 ``i18n`` 条目：先精确匹配界面语言（``zh-TW``），再匹配语言前缀（``zh``）；
2. ``stabledge.yaml`` 的 ``interface``；
3. ``agents/openai.yaml`` 的 ``interface``；
4. ``SKILL.md`` frontmatter 的 ``name`` / ``description``。

这两个 yaml 都是**可选**的：缺失时静默回退；格式错误只记一条警告并回退。本模块从不
抛异常给调用方，也不参与技能的安装、加载与校验——没有 yaml 的技能行为与以前完全一致。
"""

from __future__ import annotations

import logging
import re
from collections import OrderedDict
from pathlib import Path
from typing import Any

import yaml
from pydantic import BaseModel

from app.skills.presentation_constants import (
    DISPLAY_SOURCE_FRONTMATTER,
    DISPLAY_SOURCE_OPENAI,
    DISPLAY_SOURCE_STABLEDGE,
    FIELD_DEFAULT_PROMPT,
    FIELD_DISPLAY_NAME,
    FIELD_ICON,
    FIELD_ICON_DARK,
    FIELD_SHORT_DESCRIPTION,
    LOCALE_SEPARATOR,
    LOCALE_TAG_PATTERN,
    META_KEY_I18N,
    META_KEY_INTERFACE,
    OPENAI_ICON_FIELDS,
    OPENAI_YAML_NAME,
    PRESENTATION_CACHE_MAX_ENTRIES,
    PRESENTATION_ICON_FIELDS,
    PRESENTATION_TEXT_FIELDS,
    PRESENTATION_TEXT_MAX_CHARS,
    PRESENTATION_YAML_MAX_BYTES,
    SKILL_AGENTS_DIR,
    SKILL_PRESENTATION_INVALID,
    STABLEDGE_YAML_NAME,
)
from app.skills.presentation_icons import load_icon_data_uri
from app.skills.registry import SkillMetadata

_LOGGER = logging.getLogger(__name__)
_LOCALE_RE = re.compile(LOCALE_TAG_PATTERN)

#: 一层展示字段：``(来源, {字段: 值})``；值只会是非空字符串。
Layer = tuple[str, dict[str, str]]


class SkillPresentation(BaseModel):
    """一个技能在当前界面语言下的展示信息。``icon`` 为空时前端用默认图标。"""

    name: str
    display_name: str
    short_description: str
    default_prompt: str = ""
    icon: str | None = None
    icon_dark: str | None = None
    display_source: str = DISPLAY_SOURCE_FRONTMATTER


def normalize_locale(locale: str | None) -> str:
    """``zh_tw`` → ``zh-tw``（小写、连字符）；非法标签返回空串（等于不做 i18n 匹配）。"""
    text = (locale or "").strip()
    if not text or not _LOCALE_RE.fullmatch(text):
        return ""
    return text.replace("_", LOCALE_SEPARATOR).lower()


def _warn(path: Path, reason: str) -> None:
    _LOGGER.warning("Skill presentation %s ignored: %s (code=%s)", path, reason, SKILL_PRESENTATION_INVALID)


def read_presentation_yaml(path: Path) -> dict[str, Any] | None:
    """读一份展示 yaml；文件不存在返回 None（静默），其余问题告警后返回 None。"""
    try:
        if not path.is_file():
            return None
        if path.stat().st_size > PRESENTATION_YAML_MAX_BYTES:
            _warn(path, f"超过 {PRESENTATION_YAML_MAX_BYTES} 字节上限")
            return None
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, yaml.YAMLError) as exc:
        _warn(path, f"无法解析: {exc}")
        return None
    if data is None:
        return None
    if not isinstance(data, dict):
        _warn(path, "顶层必须是键值映射")
        return None
    return data


def _string_fields(raw: Any, keys: tuple[str, ...], path: Path, where: str) -> dict[str, str]:
    """从一个映射里取出非空字符串字段；非映射 / 非字符串字段告警后跳过。"""
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        _warn(path, f"`{where}` 必须是键值映射")
        return {}
    out: dict[str, str] = {}
    for key in keys:
        value = raw.get(key)
        if value is None:
            continue
        if not isinstance(value, str):
            _warn(path, f"`{where}.{key}` 必须是字符串")
            continue
        text = value.strip()
        if text:
            out[key] = text
    return out


def _i18n_entries(raw: Any, path: Path) -> dict[str, Any]:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        _warn(path, f"`{META_KEY_I18N}` 必须是键值映射")
        return {}
    return {normalize_locale(str(key)): value for key, value in raw.items() if normalize_locale(str(key))}


def select_i18n_entries(i18n: dict[str, Any], locale: str) -> list[tuple[str, Any]]:
    """按「精确 → 语言前缀」返回命中的 ``(locale_key, entry)``；``locale`` 须已归一化。"""
    if not locale:
        return []
    picked: list[tuple[str, Any]] = []
    if locale in i18n:
        picked.append((locale, i18n[locale]))
    prefix = locale.split(LOCALE_SEPARATOR, 1)[0]
    if prefix != locale and prefix in i18n:
        picked.append((prefix, i18n[prefix]))
    return picked


def stabledge_layers(skill_dir: Path, locale: str) -> list[Layer]:
    """``stabledge.yaml`` 贡献的层：命中的 i18n 条目在前，``interface`` 在后。"""
    path = skill_dir / SKILL_AGENTS_DIR / STABLEDGE_YAML_NAME
    data = read_presentation_yaml(path)
    if data is None:
        return []
    keys = PRESENTATION_TEXT_FIELDS + PRESENTATION_ICON_FIELDS
    layers: list[Layer] = []
    for key, entry in select_i18n_entries(_i18n_entries(data.get(META_KEY_I18N), path), locale):
        layers.append((DISPLAY_SOURCE_STABLEDGE, _string_fields(entry, keys, path, f"{META_KEY_I18N}.{key}")))
    layers.append(
        (DISPLAY_SOURCE_STABLEDGE, _string_fields(data.get(META_KEY_INTERFACE), keys, path, META_KEY_INTERFACE))
    )
    return layers


def openai_layer(skill_dir: Path) -> list[Layer]:
    """``openai.yaml`` 的 ``interface``；``icon_small`` / ``icon_large`` 映射成 ``icon``。"""
    path = skill_dir / SKILL_AGENTS_DIR / OPENAI_YAML_NAME
    data = read_presentation_yaml(path)
    if data is None:
        return []
    fields = _string_fields(
        data.get(META_KEY_INTERFACE), PRESENTATION_TEXT_FIELDS + OPENAI_ICON_FIELDS, path, META_KEY_INTERFACE
    )
    for icon_key in OPENAI_ICON_FIELDS:
        icon = fields.pop(icon_key, None)
        if icon and FIELD_ICON not in fields:
            fields[FIELD_ICON] = icon
    return [(DISPLAY_SOURCE_OPENAI, fields)]


def _pick_text(layers: list[Layer], field: str) -> tuple[str, str] | None:
    for source, fields in layers:
        value = fields.get(field)
        if value:
            return source, value[: PRESENTATION_TEXT_MAX_CHARS[field]]
    return None


def _pick_icon(layers: list[Layer], field: str, skill_dir: Path) -> str | None:
    """图标逐层尝试：某层的路径不可用（越界 / 超限 / 恶意 svg）就继续看下一层。"""
    for _, fields in layers:
        raw = fields.get(field)
        if raw:
            uri = load_icon_data_uri(skill_dir, raw)
            if uri:
                return uri
    return None


def build_presentation(skill: SkillMetadata, locale: str) -> SkillPresentation:
    """计算单个技能的展示信息；``locale`` 须已归一化。永不抛异常。"""
    layers: list[Layer] = []
    skill_dir = Path(skill.source_path) if skill.source_path else None
    if skill_dir is not None and skill_dir.is_dir():
        layers = stabledge_layers(skill_dir, locale) + openai_layer(skill_dir)
    name = _pick_text(layers, FIELD_DISPLAY_NAME)
    description = _pick_text(layers, FIELD_SHORT_DESCRIPTION)
    prompt = _pick_text(layers, FIELD_DEFAULT_PROMPT)
    icon = _pick_icon(layers, FIELD_ICON, skill_dir) if skill_dir else None
    icon_dark = _pick_icon(layers, FIELD_ICON_DARK, skill_dir) if skill_dir else None
    return SkillPresentation(
        name=skill.name,
        display_name=name[1] if name else skill.name,
        short_description=description[1] if description else skill.description,
        default_prompt=prompt[1] if prompt else "",
        icon=icon,
        icon_dark=icon_dark,
        display_source=name[0] if name else DISPLAY_SOURCE_FRONTMATTER,
    )


_CACHE: OrderedDict[tuple[str, str, str, str], SkillPresentation] = OrderedDict()


def clear_presentation_cache() -> None:
    _CACHE.clear()


def presentation_for(skill: SkillMetadata, locale: str | None) -> SkillPresentation:
    """带缓存的 :func:`build_presentation`。键含 ``dir_hash``：目录内容一变就重新解析。"""
    normalized = normalize_locale(locale)
    if not skill.dir_hash:
        return _safe_build(skill, normalized)
    key = (skill.name, skill.source_path, skill.dir_hash, normalized)
    cached = _CACHE.get(key)
    if cached is not None:
        _CACHE.move_to_end(key)
        return cached
    result = _safe_build(skill, normalized)
    _CACHE[key] = result
    while len(_CACHE) > PRESENTATION_CACHE_MAX_ENTRIES:
        _CACHE.popitem(last=False)
    return result


def _safe_build(skill: SkillMetadata, locale: str) -> SkillPresentation:
    try:
        return build_presentation(skill, locale)
    except Exception as exc:  # 展示元数据绝不能让技能列表接口失败
        _warn(Path(skill.source_path or skill.name), f"解析异常: {exc}")
        return SkillPresentation(name=skill.name, display_name=skill.name, short_description=skill.description)
