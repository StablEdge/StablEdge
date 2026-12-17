"""技能 `paths` 的匹配语义：固定为 gitignore 风格，不随运行环境变化。"""

from __future__ import annotations

import pytest

from app.skills.registry import SkillMetadata, SkillRegistry


def _registry(*patterns: str) -> SkillRegistry:
    registry = SkillRegistry()
    registry.register(SkillMetadata(name="docs", description="文档", paths=list(patterns)))
    return registry


@pytest.mark.parametrize(
    ("pattern", "path", "matched"),
    [
        ("**/*.docx", "report.docx", True),
        ("**/*.docx", "D:/proj/sub/report.docx", True),
        ("*.pdf", "D:/proj/a.pdf", True),
        ("src/*.ts", "src/a/b.ts", False),
        ("**/*.docx", "report.pdf", False),
    ],
)
def test_paths_use_gitignore_semantics(pattern: str, path: str, matched: bool) -> None:
    assert _registry(pattern).check_conditional_paths([path]) == (["docs"] if matched else [])


@pytest.mark.parametrize(
    ("patterns", "path", "matched"),
    [
        (("*.md", "!README.md"), "README.md", False),
        (("*.md", "!README.md"), "guide/intro.md", True),
        (("*.md", "!README.md", "README.md"), "README.md", True),
    ],
)
def test_negation_is_resolved_by_the_last_matching_pattern(patterns: tuple[str, ...], path: str, matched: bool) -> None:
    assert _registry(*patterns).check_conditional_paths([path]) == (["docs"] if matched else [])


@pytest.mark.parametrize(
    ("pattern", "path", "matched"),
    [
        ("docs/", "docs/a.md", True),
        ("docs/", "src/docs/deep/a.md", True),
        ("docs/", "docs.md", False),
        ("/docs/", "src/docs/a.md", False),
    ],
)
def test_directory_patterns_match_files_beneath_the_directory(pattern: str, path: str, matched: bool) -> None:
    assert _registry(pattern).check_conditional_paths([path]) == (["docs"] if matched else [])


def test_windows_separators_are_normalized() -> None:
    assert _registry("**/*.docx").check_conditional_paths([r"D:\proj\report.docx"]) == ["docs"]
