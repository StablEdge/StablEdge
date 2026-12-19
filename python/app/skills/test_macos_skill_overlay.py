"""内置 stabledge 手册的 macOS 改写门禁（python/macos_skill_overlay.py，mac 分支保护清单 §52）。

任何平台都跑：合并 domode 后这里失败，说明手册原文变了或新增了 Windows 专属内容，
按失败信息更新 `macos_skill_overlay.OVERLAYS`，不要改 domode 的原文。
"""

from __future__ import annotations

import re
import shutil
from pathlib import Path

import pytest

import macos_skill_overlay as overlay
from app.skills.loader import parse_skill_full
from app.skills.progressive import build_progressive_document

BUILTIN_ROOT = Path(__file__).parent / "builtin"
REFERENCE_MAX_LINES = 350
# 有改写条目的内置 Skill 目录；打包日志「macOS skill overlay: N files rewritten」的 N 即改写文件数。
OVERLAID_SKILLS = ("stabledge", "plugin-creator")
EXPECTED_REWRITTEN_FILES = 12
PLUGIN_DELIVERY = "plugin-creator/delivery-troubleshooting.md"


@pytest.fixture()
def staged(tmp_path: Path) -> Path:
    root = tmp_path / "builtin"
    for skill in OVERLAID_SKILLS:
        shutil.copytree(BUILTIN_ROOT / skill, root / skill)
    return root


def test_every_anchor_matches_exactly_once() -> None:
    for rel_path, anchor, replacement in overlay.OVERLAYS:
        text = (BUILTIN_ROOT / rel_path).read_text(encoding="utf-8")
        assert text.count(anchor) == 1, f"{rel_path}: {anchor[:60]!r}"
        assert anchor != replacement


def test_overlay_leaves_no_windows_only_text(staged: Path) -> None:
    changed = overlay.apply_macos_overlay(staged)
    assert set(changed) == set(overlay.overlay_targets())
    # 残留扫描只管 stabledge 手册；plugin-creator 要讲 Windows 插件的写法，只做定点改写。
    for md in (staged / "stabledge").rglob("*.md"):
        assert overlay.find_windows_only_text(md.read_text(encoding="utf-8")) == [], md.name


def test_rewritten_file_count_matches_build_log(staged: Path) -> None:
    """打包日志「macOS skill overlay: 12 files rewritten」（docs/MacOS-only/pkg打包.md 引用了这个数）。"""
    assert len(overlay.apply_macos_overlay(staged)) == EXPECTED_REWRITTEN_FILES
    assert {target.split("/", 1)[0] for target in overlay.overlay_targets()} == set(OVERLAID_SKILLS)


def test_plugin_creator_delivery_uses_macos_paths_and_finder(staged: Path) -> None:
    overlay.apply_macos_overlay(staged)
    text = (staged / PLUGIN_DELIVERY).read_text(encoding="utf-8")
    for windows_only in ("%WINDIR%", "%ProgramFiles%", "资源管理器"):
        assert windows_only not in text
    assert "StablEdge.app/Contents/Resources" in text
    assert "StablEdge.app/Contents/MacOS" in text
    assert "在访达中双击 `.seplugin`" in text
    # 源文件（Windows 版）不动。
    original = (BUILTIN_ROOT / PLUGIN_DELIVERY).read_text(encoding="utf-8")
    assert "%WINDIR%" in original and "在资源管理器里双击" in original


def test_upstream_manual_still_needs_overlay() -> None:
    """守护扫描本身：原文确实有 Windows 专属内容，扫描器能认出来。"""
    hits = []
    for md in (BUILTIN_ROOT / "stabledge").rglob("*.md"):
        hits += overlay.find_windows_only_text(md.read_text(encoding="utf-8"))
    assert any("PowerShell" in hit for hit in hits)
    assert any("%APPDATA%" in hit for hit in hits)


def test_overlaid_manual_keeps_progressive_structure(staged: Path) -> None:
    overlay.apply_macos_overlay(staged)
    skill_dir = staged / "stabledge"
    parsed = parse_skill_full((skill_dir / "SKILL.md").read_text(encoding="utf-8"))
    assert parsed is not None and parsed.progressive is not None
    assert parsed.progressive_errors == []
    on_disk = {f"references/{path.name}" for path in (skill_dir / "references").glob("*.md")}
    assert {resource.path for resource in parsed.progressive.resources} == on_disk
    for resource in parsed.progressive.resources:
        lines = (skill_dir / resource.path).read_text(encoding="utf-8").splitlines()
        assert len(lines) <= REFERENCE_MAX_LINES, resource.path

    original = parse_skill_full((BUILTIN_ROOT / "stabledge" / "SKILL.md").read_text(encoding="utf-8"))
    pattern = re.compile(r"^## .*\{#([a-z0-9-]+)\}\s*$", re.M)
    assert pattern.findall(parsed.instructions) == pattern.findall(original.instructions)

    document, errors = build_progressive_document(parsed.instructions, parsed.progressive, "abc", skill_dir)
    assert errors == [] and document is not None


def test_missing_anchor_fails_the_build(staged: Path) -> None:
    target = staged / "stabledge" / "references" / "settings-agent.md"
    target.write_text(target.read_text(encoding="utf-8").replace("Program Files", "Program-Files"), encoding="utf-8")
    with pytest.raises(overlay.OverlayError, match="锚点出现 0 次"):
        overlay.apply_macos_overlay(staged)


def test_new_windows_only_text_fails_the_build(staged: Path) -> None:
    target = staged / "stabledge" / "references" / "modes-chat.md"
    target.write_text(target.read_text(encoding="utf-8") + "\n- 按 Alt+F4 关闭。\n", encoding="utf-8")
    with pytest.raises(overlay.OverlayError, match="Windows 专属内容"):
        overlay.apply_macos_overlay(staged)
