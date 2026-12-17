"""frontmatter ``metadata`` 放宽为 ``dict[str, Any]`` 的回归：嵌套 requires 可解析，展示字段只取字符串。"""

from __future__ import annotations

import pytest

from app.config import config
from app.skills.install_service import SkillInstallService, SkillInstallValidateRequest
from app.skills.loader import parse_skill_metadata

NESTED_SKILL_MD = (
    "---\nname: lark-demo\ndescription: Demo\n"
    "metadata:\n  category: office\n  tags: a, b\n"
    "  requires:\n    bins: [lark-cli]\n    mcp: [lark-mcp]\n---\nbody"
)
MIXED_SKILL_MD = (
    "---\nname: mixed-demo\ndescription: Demo\n"
    "metadata:\n  category: {nested: x}\n  tags: [a, b]\n  requires:\n    bins: [gh]\n---\nbody"
)
FLAT_SKILL_MD = (
    "---\nname: flat-demo\ndescription: Demo\n"
    "metadata:\n  category: dev\n  tags: one, two\n  short-description: hi\n---\nbody"
)


@pytest.fixture(autouse=True)
def _skill_scopes(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "skills_dir", str(tmp_path))
    monkeypatch.setattr(config, "cache_dir", str(tmp_path))


def _validate(tmp_path, name: str, content: str):
    candidate = tmp_path / "skill_install" / "preview" / name
    candidate.mkdir(parents=True)
    (candidate / "SKILL.md").write_text(content, encoding="utf-8")
    return SkillInstallService(object()).validate(SkillInstallValidateRequest(candidate_path=str(candidate)))


def test_nested_requires_parses_and_keeps_structure() -> None:
    meta = parse_skill_metadata(NESTED_SKILL_MD)
    assert meta is not None
    assert meta.metadata is not None
    assert meta.metadata["requires"] == {"bins": ["lark-cli"], "mcp": ["lark-mcp"]}


def test_nested_requires_validates_with_string_fields(tmp_path) -> None:
    result = _validate(tmp_path, "lark-demo", NESTED_SKILL_MD)
    assert result.metadata.name == "lark-demo"
    assert result.metadata.category == "office"
    assert result.metadata.tags == ["a", "b"]


def test_mixed_types_ignore_non_string_category_and_tags(tmp_path) -> None:
    result = _validate(tmp_path, "mixed-demo", MIXED_SKILL_MD)
    assert result.metadata.category == ""
    assert result.metadata.tags == []


def test_flat_string_metadata_behaviour_unchanged(tmp_path) -> None:
    meta = parse_skill_metadata(FLAT_SKILL_MD)
    assert meta is not None
    assert meta.metadata == {"category": "dev", "tags": "one, two", "short-description": "hi"}
    result = _validate(tmp_path, "flat-demo", FLAT_SKILL_MD)
    assert result.metadata.category == "dev"
    assert result.metadata.tags == ["one", "two"]
