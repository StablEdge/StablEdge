"""`agents/stabledge.yaml` 展示元数据：解析、i18n 选择、回退与图标净化。"""

from __future__ import annotations

import base64
import logging
import textwrap
from pathlib import Path

import pytest

from app.skills.presentation import (
    build_presentation,
    clear_presentation_cache,
    normalize_locale,
    presentation_for,
    select_i18n_entries,
)
from app.skills.presentation_constants import (
    DISPLAY_SOURCE_FRONTMATTER,
    DISPLAY_SOURCE_OPENAI,
    DISPLAY_SOURCE_STABLEDGE,
    ICON_MAX_BYTES,
    PNG_SIGNATURE,
    PRESENTATION_TEXT_MAX_CHARS,
    PRESENTATION_YAML_MAX_BYTES,
    SKILL_PRESENTATION_INVALID,
)
from app.skills.presentation_icons import load_icon_data_uri
from app.skills.registry import SkillMetadata

_SVG_EN = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>'
_SVG_ZH = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>'

_STABLEDGE_YAML = """
interface:
  display_name: "Skill Creator"
  short_description: "Create or update a skill"
  icon: "assets/icon.svg"
  default_prompt: "Use $demo to build a skill"
i18n:
  zh-CN:
    display_name: "技能创作"
    short_description: "创建或更新技能"
    icon: "assets/icon-zh.svg"
  zh:
    display_name: "技能创作（通用中文）"
    default_prompt: "用 $demo 创建技能"
  en:
    display_name: "Skill Creator (en)"
"""

_OPENAI_YAML = """
interface:
  display_name: "OpenAI Name"
  short_description: "OpenAI short description"
  icon_small: "./assets/small.png"
"""


def _skill_dir(tmp_path: Path, files: dict[str, str | bytes]) -> Path:
    root = tmp_path / "demo"
    root.mkdir()
    for rel, content in files.items():
        target = root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(content, bytes):
            target.write_bytes(content)
        else:
            target.write_text(textwrap.dedent(content), encoding="utf-8")
    return root


def _skill(root: Path | None, *, dir_hash: str = "") -> SkillMetadata:
    return SkillMetadata(
        name="demo",
        description="Frontmatter description",
        source_path=str(root) if root else "",
        dir_hash=dir_hash,
    )


def _decoded(uri: str | None) -> bytes:
    assert uri is not None
    return base64.b64decode(uri.split(",", 1)[1])


@pytest.fixture(autouse=True)
def _reset_cache():
    clear_presentation_cache()
    yield
    clear_presentation_cache()


# ---------------------------------------------------------------- locale


@pytest.mark.parametrize(
    ("raw", "expected"),
    [("zh-CN", "zh-cn"), ("zh_TW", "zh-tw"), ("EN", "en"), ("", ""), (None, ""), ("../x", ""), ("zh CN", "")],
)
def test_normalize_locale(raw, expected) -> None:
    assert normalize_locale(raw) == expected


def test_select_i18n_entries_exact_then_prefix() -> None:
    entries = {"zh-tw": "tw", "zh": "zh", "en": "en"}
    assert select_i18n_entries(entries, "zh-tw") == [("zh-tw", "tw"), ("zh", "zh")]
    assert select_i18n_entries(entries, "zh-hk") == [("zh", "zh")]
    assert select_i18n_entries(entries, "zh") == [("zh", "zh")]
    assert select_i18n_entries(entries, "fr-fr") == []
    assert select_i18n_entries(entries, "") == []


# ---------------------------------------------------------------- success


def test_chinese_locale_uses_exact_i18n_entry_and_icon(tmp_path) -> None:
    root = _skill_dir(
        tmp_path,
        {
            "agents/stabledge.yaml": _STABLEDGE_YAML,
            "agents/openai.yaml": _OPENAI_YAML,
            "assets/icon.svg": _SVG_EN,
            "assets/icon-zh.svg": _SVG_ZH,
        },
    )
    result = build_presentation(_skill(root), "zh-cn")
    assert result.display_name == "技能创作"
    assert result.short_description == "创建或更新技能"
    # 精确条目没有 default_prompt：回退到前缀条目 `zh`。
    assert result.default_prompt == "用 $demo 创建技能"
    assert result.display_source == DISPLAY_SOURCE_STABLEDGE
    assert b"circle" in _decoded(result.icon)
    assert result.icon is not None and result.icon.startswith("data:image/svg+xml;base64,")


def test_english_locale_uses_prefix_entry_then_interface(tmp_path) -> None:
    root = _skill_dir(
        tmp_path,
        {"agents/stabledge.yaml": _STABLEDGE_YAML, "assets/icon.svg": _SVG_EN, "assets/icon-zh.svg": _SVG_ZH},
    )
    result = build_presentation(_skill(root), "en-us")
    assert result.display_name == "Skill Creator (en)"
    assert result.short_description == "Create or update a skill"
    assert result.default_prompt == "Use $demo to build a skill"
    assert b"rect" in _decoded(result.icon)


def test_unmatched_locale_uses_interface(tmp_path) -> None:
    root = _skill_dir(tmp_path, {"agents/stabledge.yaml": _STABLEDGE_YAML})
    result = build_presentation(_skill(root), "fr-fr")
    assert result.display_name == "Skill Creator"
    assert result.icon is None  # 图标文件不存在：回退默认图标


def test_icon_dark_is_resolved_independently(tmp_path) -> None:
    root = _skill_dir(
        tmp_path,
        {
            "agents/stabledge.yaml": 'interface:\n  icon: "a.svg"\n  icon_dark: "b.svg"\n',
            "a.svg": _SVG_EN,
            "b.svg": _SVG_ZH,
        },
    )
    result = build_presentation(_skill(root), "")
    assert b"rect" in _decoded(result.icon)
    assert b"circle" in _decoded(result.icon_dark)


def test_png_icon_is_inlined(tmp_path) -> None:
    png = PNG_SIGNATURE + b"rest"
    root = _skill_dir(tmp_path, {"agents/stabledge.yaml": 'interface:\n  icon: "i.png"\n', "i.png": png})
    result = build_presentation(_skill(root), "")
    assert result.icon is not None and result.icon.startswith("data:image/png;base64,")
    assert _decoded(result.icon) == png


# ---------------------------------------------------------------- fallback


def test_without_stabledge_yaml_falls_back_to_openai_yaml(tmp_path) -> None:
    root = _skill_dir(tmp_path, {"agents/openai.yaml": _OPENAI_YAML, "assets/small.png": PNG_SIGNATURE + b"x"})
    result = build_presentation(_skill(root), "zh-cn")
    assert result.display_name == "OpenAI Name"
    assert result.short_description == "OpenAI short description"
    assert result.display_source == DISPLAY_SOURCE_OPENAI
    assert result.icon is not None and result.icon.startswith("data:image/png")


def test_field_level_fallback_from_stabledge_to_openai(tmp_path) -> None:
    root = _skill_dir(
        tmp_path,
        {"agents/stabledge.yaml": 'interface:\n  display_name: "SE Name"\n', "agents/openai.yaml": _OPENAI_YAML},
    )
    result = build_presentation(_skill(root), "en")
    assert result.display_name == "SE Name"
    assert result.short_description == "OpenAI short description"


def test_without_any_yaml_falls_back_to_frontmatter(tmp_path, caplog) -> None:
    root = _skill_dir(tmp_path, {"SKILL.md": "---\nname: demo\n---\n"})
    with caplog.at_level(logging.WARNING):
        result = build_presentation(_skill(root), "zh-cn")
    assert result.display_name == "demo"
    assert result.short_description == "Frontmatter description"
    assert result.display_source == DISPLAY_SOURCE_FRONTMATTER
    assert result.icon is None
    assert SKILL_PRESENTATION_INVALID not in caplog.text  # 缺失文件不告警


def test_skill_without_directory_uses_frontmatter() -> None:
    result = build_presentation(_skill(None), "zh-cn")
    assert result.display_name == "demo" and result.icon is None


# ---------------------------------------------------------------- failure


@pytest.mark.parametrize(
    "content",
    [
        "interface: [unclosed",  # 非法 YAML
        "- just\n- a list\n",  # 顶层不是映射
        "interface: 3\ni18n: nope\n",  # 子节点类型错误
        "interface:\n  display_name: 42\n",  # 字段不是字符串
    ],
)
def test_malformed_stabledge_yaml_warns_and_falls_back(tmp_path, caplog, content) -> None:
    root = _skill_dir(tmp_path, {"agents/stabledge.yaml": content, "agents/openai.yaml": _OPENAI_YAML})
    with caplog.at_level(logging.WARNING):
        result = build_presentation(_skill(root), "zh-cn")
    assert result.display_name == "OpenAI Name"
    assert SKILL_PRESENTATION_INVALID in caplog.text


def test_non_utf8_yaml_falls_back(tmp_path) -> None:
    root = _skill_dir(tmp_path, {"agents/stabledge.yaml": b"\xff\xfe\x00bad"})
    assert build_presentation(_skill(root), "").display_name == "demo"


def test_oversized_yaml_is_ignored(tmp_path) -> None:
    body = 'interface:\n  display_name: "Big"\n' + "#" * PRESENTATION_YAML_MAX_BYTES
    root = _skill_dir(tmp_path, {"agents/stabledge.yaml": body})
    assert build_presentation(_skill(root), "").display_name == "demo"


def test_empty_yaml_is_silently_ignored(tmp_path) -> None:
    root = _skill_dir(tmp_path, {"agents/stabledge.yaml": ""})
    assert build_presentation(_skill(root), "").display_name == "demo"


def test_text_fields_are_truncated(tmp_path) -> None:
    limit = PRESENTATION_TEXT_MAX_CHARS["display_name"]
    root = _skill_dir(tmp_path, {"agents/stabledge.yaml": f'interface:\n  display_name: "{"x" * (limit + 10)}"\n'})
    assert len(build_presentation(_skill(root), "").display_name) == limit


@pytest.mark.parametrize(
    "icon",
    ["../outside.svg", "/etc/passwd.svg", "C:/Windows/x.svg", "~/x.svg", "assets/icon.gif", "missing.svg"],
)
def test_rejected_icon_paths_fall_back_to_next_layer(tmp_path, icon) -> None:
    (tmp_path / "outside.svg").write_text(_SVG_EN, encoding="utf-8")
    root = _skill_dir(
        tmp_path,
        {
            "agents/stabledge.yaml": f'interface:\n  icon: "{icon}"\n',
            "agents/openai.yaml": 'interface:\n  icon_small: "ok.svg"\n',
            "assets/icon.gif": b"GIF89a",
            "ok.svg": _SVG_ZH,
        },
    )
    result = build_presentation(_skill(root), "")
    assert b"circle" in _decoded(result.icon)


@pytest.mark.parametrize("icon", [".", "./"])
def test_empty_path_icon_only_drops_icon(tmp_path, icon) -> None:
    root = _skill_dir(tmp_path, {"agents/stabledge.yaml": f'interface:\n  display_name: "SE Name"\n  icon: "{icon}"\n'})
    assert load_icon_data_uri(root, icon) is None
    result = build_presentation(_skill(root), "")
    assert result.display_name == "SE Name"
    assert result.icon is None


def test_oversized_icon_is_rejected(tmp_path) -> None:
    big = PNG_SIGNATURE + b"0" * ICON_MAX_BYTES
    root = _skill_dir(tmp_path, {"agents/stabledge.yaml": 'interface:\n  icon: "i.png"\n', "i.png": big})
    assert build_presentation(_skill(root), "").icon is None


def test_fake_png_is_rejected(tmp_path) -> None:
    root = _skill_dir(tmp_path, {"agents/stabledge.yaml": 'interface:\n  icon: "i.png"\n', "i.png": b"<svg/>"})
    assert build_presentation(_skill(root), "").icon is None


def test_malicious_svg_is_sanitized(tmp_path) -> None:
    evil = (
        '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">'
        "<script>alert(2)</script>"
        '<a href="javascript:alert(3)"><rect width="1" height="1"/></a>'
        '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>'
        '<circle r="1" onclick="alert(4)" fill="url(https://evil.example/x)"/>'
        "</svg>"
    )
    root = _skill_dir(tmp_path, {"agents/stabledge.yaml": 'interface:\n  icon: "e.svg"\n', "e.svg": evil})
    cleaned = _decoded(build_presentation(_skill(root), "").icon).decode("utf-8").lower()
    for needle in ("script", "onload", "onclick", "javascript", "foreignobject", "evil.example", "<a"):
        assert needle not in cleaned
    assert "circle" in cleaned


def test_svg_with_entities_is_rejected(tmp_path) -> None:
    bomb = '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY a "aaaa">]><svg xmlns="http://www.w3.org/2000/svg">&a;</svg>'
    root = _skill_dir(tmp_path, {"agents/stabledge.yaml": 'interface:\n  icon: "b.svg"\n', "b.svg": bomb})
    assert build_presentation(_skill(root), "").icon is None


# ---------------------------------------------------------------- cache


def test_cache_is_keyed_by_dir_hash_and_locale(tmp_path) -> None:
    root = _skill_dir(tmp_path, {"agents/stabledge.yaml": _STABLEDGE_YAML})
    first = presentation_for(_skill(root, dir_hash="h1"), "zh-CN")
    assert first.display_name == "技能创作"
    (root / "agents" / "stabledge.yaml").write_text('interface:\n  display_name: "Changed"\n', encoding="utf-8")
    assert presentation_for(_skill(root, dir_hash="h1"), "zh-CN").display_name == "技能创作"
    assert presentation_for(_skill(root, dir_hash="h2"), "zh-CN").display_name == "Changed"
    assert presentation_for(_skill(root, dir_hash="h2"), "en").display_name == "Changed"


def test_broken_stabledge_yaml_does_not_affect_discovery(tmp_path) -> None:
    from app.skills.loader import discover_skills_with_diagnostics

    skill_dir = tmp_path / "user" / "demo"
    (skill_dir / "agents").mkdir(parents=True)
    (skill_dir / "SKILL.md").write_text("---\nname: demo\ndescription: d\n---\nbody\n", encoding="utf-8")
    (skill_dir / "agents" / "stabledge.yaml").write_text("interface: [broken", encoding="utf-8")
    skills, diagnostics = discover_skills_with_diagnostics(str(tmp_path))
    assert "demo" in {s.name for s in skills}
    assert diagnostics == []


@pytest.mark.asyncio
async def test_presentation_route_lists_registry_skills(monkeypatch, tmp_path) -> None:
    from app.api import skill_routes
    from app.skills.registry import SkillRegistry

    root = _skill_dir(tmp_path, {"agents/stabledge.yaml": _STABLEDGE_YAML})
    registry = SkillRegistry()
    registry.register(_skill(root, dir_hash="h"))
    monkeypatch.setattr(skill_routes, "get_shared_registry", lambda: registry)
    zh = await skill_routes.list_skill_presentations(locale="zh-CN")
    en = await skill_routes.list_skill_presentations(locale="en-US")
    assert [p.display_name for p in zh.data] == ["技能创作"]
    assert [p.display_name for p in en.data] == ["Skill Creator (en)"]


def test_presentation_for_never_raises(monkeypatch, tmp_path) -> None:
    from app.skills import presentation as module

    def boom(*_args, **_kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(module, "build_presentation", boom)
    result = presentation_for(_skill(tmp_path), "zh-CN")
    assert result.display_name == "demo"
