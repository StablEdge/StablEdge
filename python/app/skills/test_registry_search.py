from __future__ import annotations

from app.skills.registry import SkillMetadata, SkillRegistry


def test_search_skills_ranks_name_before_description() -> None:
    registry = SkillRegistry()
    registry.register(SkillMetadata(name="pptx", description="PowerPoint 幻灯片 演示文稿"))
    registry.register(SkillMetadata(name="slides", description="pptx PowerPoint helper"))

    result = registry.search_skills("pptx", top_k=2)

    assert [skill.name for skill in result] == ["pptx", "slides"]


def test_search_skills_uses_paths_and_caps_top_k() -> None:
    registry = SkillRegistry()
    registry.register(SkillMetadata(name="docx", description="Word 文档", paths=["**/*.docx"]))
    registry.register(SkillMetadata(name="xlsx", description="Excel 表格", paths=["**/*.xlsx"]))

    result = registry.search_skills(".xlsx", top_k=1)

    assert [skill.name for skill in result] == ["xlsx"]


def test_search_skills_empty_query_returns_empty() -> None:
    registry = SkillRegistry()
    registry.register(SkillMetadata(name="pdf", description="PDF 文档"))

    assert registry.search_skills("", top_k=5) == []
