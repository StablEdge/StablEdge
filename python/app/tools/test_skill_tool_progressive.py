from __future__ import annotations

import asyncio
from pathlib import Path

from app.skills.constants import SKILL_ACTION_COPY_FILE, SKILL_ACTION_LOAD, SKILL_ACTION_READ_SECTION
from app.skills.loader import compute_dir_hash, discover_skills, parse_skill_metadata
from app.skills.registry import SkillRegistry
from app.tools.skill_tool import create_skill_tool


def _progressive_skill(tmp_path: Path, *, context: str = "inline") -> SkillRegistry:
    root = tmp_path / f"progressive-{context}"
    root.mkdir()
    content = (
        "---\n"
        "name: progressive-demo\n"
        "description: Progressive demo\n"
        f"context: {context}\n"
        "progressive:\n"
        "  always: [safety]\n"
        "---\n"
        "## 安全边界 {#safety}\n必须始终遵守。\n"
        "## 打包流程 {#packing}\n这是仅在打包时需要的细节。"
    )
    (root / "SKILL.md").write_text(content, encoding="utf-8")
    skill = parse_skill_metadata(content)
    assert skill is not None
    skill.source_path = str(root)
    skill.dir_hash = compute_dir_hash(root)
    registry = SkillRegistry()
    registry.register(skill)
    return registry


def test_progressive_load_returns_cover_without_ordinary_section(tmp_path: Path) -> None:
    tool = create_skill_tool(_progressive_skill(tmp_path))

    result = tool.invoke(
        {
            "action_name": "加载渐进技能",
            "action": SKILL_ACTION_LOAD,
            "skill_name": "progressive-demo",
        }
    )

    assert "必须始终遵守" in result
    assert "`packing`" in result
    assert "这是仅在打包时需要的细节" not in result


def test_progressive_read_section_uses_stable_id_and_pagination(tmp_path: Path) -> None:
    tool = create_skill_tool(_progressive_skill(tmp_path))

    result = tool.invoke(
        {
            "action_name": "读取打包章节",
            "action": SKILL_ACTION_READ_SECTION,
            "skill_name": "progressive-demo",
            "section_id": "packing",
            "offset": 1,
            "limit": 1,
        }
    )

    assert "progressive-demo/packing" in result
    assert "2|这是仅在打包时需要的细节" in result


def test_fork_progressive_sync_load_fails_closed_without_body(tmp_path: Path) -> None:
    tool = create_skill_tool(_progressive_skill(tmp_path, context="fork"))

    result = tool.invoke(
        {
            "action_name": "运行 fork 技能",
            "action": SKILL_ACTION_LOAD,
            "skill_name": "progressive-demo",
        }
    )

    assert "requires isolated asynchronous fork execution" in result
    assert "这是仅在打包时需要的细节" not in result


def test_resource_roles_are_annotations_and_do_not_gate_copy(monkeypatch) -> None:
    pdf = next(skill for skill in discover_skills("", metadata_only=True) if skill.name == "pdf")
    registry = SkillRegistry()
    registry.register(pdf)
    calls: list[str] = []

    class _Proxy:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def file_write_bytes(self, path: str, data: bytes, thread_id=None) -> None:
            calls.append(path)

    monkeypatch.setattr("app.security_proxy.RustSecurityProxy", _Proxy)
    tool = create_skill_tool(registry)

    reference = asyncio.run(
        tool.ainvoke(
            {
                "action_name": "错误复制参考",
                "action": SKILL_ACTION_COPY_FILE,
                "skill_name": "pdf",
                "path": "reference.md",
            }
        )
    )
    executable = asyncio.run(
        tool.ainvoke(
            {
                "action_name": "复制脚本",
                "action": SKILL_ACTION_COPY_FILE,
                "skill_name": "pdf",
                "path": "scripts/extract_text.py",
            }
        )
    )

    assert "复制到工作区" in reference
    assert "复制到工作区" in executable
    assert calls == ["reference.md", "scripts/extract_text.py"]
