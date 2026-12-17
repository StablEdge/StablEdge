from __future__ import annotations

import re
from pathlib import Path

from app.skills.loader import discover_skills, parse_skill_full
from app.skills.progressive import build_progressive_document
from app.skills.registry import SkillRegistry


def _parse(body: str, frontmatter: str = ""):
    content = f"---\nname: demo\ndescription: demo\nprogressive:\n  always: [safety]\n{frontmatter}---\n{body}"
    parsed = parse_skill_full(content)
    assert parsed is not None and parsed.progressive is not None
    return parsed


def test_builds_always_cover_and_fenced_code_aware_index(tmp_path: Path) -> None:
    parsed = _parse(
        "## 安全边界 {#safety}\n必须遵守。\n"
        "```markdown\n## 不是章节 {#fake}\n```\n"
        "## 工作流 {#workflow}\n步骤。\n"
        "### 打包 {#packing}\n只打包。",
    )

    document, errors = build_progressive_document(
        parsed.instructions,
        parsed.progressive,
        "abc",
        tmp_path,
    )

    assert errors == []
    assert document is not None
    assert "必须遵守" in document.always_content
    assert "fake" not in document.index_content
    assert document.section_by_id("workflow").content.endswith("只打包。")  # type: ignore[union-attr]
    assert document.section_by_id("packing").content.endswith("只打包。")  # type: ignore[union-attr]


def test_rejects_missing_duplicate_and_unknown_section_ids(tmp_path: Path) -> None:
    parsed = _parse(
        "## 无 ID\n内容\n## A {#same}\n内容\n## B {#same}\n内容",
    )

    document, errors = build_progressive_document(
        parsed.instructions,
        parsed.progressive,
        "abc",
        tmp_path,
    )

    assert document is None
    assert any("stable" in error for error in errors)
    assert any("duplicate" in error for error in errors)
    assert any("unknown" in error for error in errors)


def test_validates_resource_roles_paths_and_existence(tmp_path: Path) -> None:
    (tmp_path / "reference.md").write_text("ref", encoding="utf-8")
    parsed = _parse(
        "## 安全 {#safety}\n内容",
        "resources:\n  - path: reference.md\n    role: reference\n",
    )
    document, errors = build_progressive_document(
        parsed.instructions,
        parsed.progressive,
        "abc",
        tmp_path,
    )
    assert errors == []
    assert document is not None
    assert document.resources[0].role == "reference"

    unsafe = _parse(
        "## 安全 {#safety}\n内容",
        "resources:\n  - path: ../secret.md\n    role: unknown\n",
    )
    assert unsafe.progressive_errors


def test_embedded_builtins_use_progressive_except_upstream_standard() -> None:
    registry = SkillRegistry()
    builtins = [skill for skill in discover_skills("", metadata_only=True) if skill.is_builtin]
    assert {skill.name for skill in builtins} == {
        "docx",
        "pdf",
        "plugin-creator",
        "pptx",
        "project-learning-review",
        "skill-creator",
        "stabledge",
        "theme-creator",
        "xlsx",
    }
    for skill in builtins:
        registry.register(skill)
        if skill.name == "skill-creator":
            # Anthropic's upstream standard package is pinned byte-for-byte.
            # It intentionally uses the portable Agent Skills body contract,
            # not StablEdge's optional Progressive extension.
            assert skill.progressive is None
            assert skill.progressive_errors == []
            continue
        assert skill.progressive is not None, skill.name
        assert skill.progressive_errors == [], skill.name
        assert registry.load_progressive_document(skill.name) is not None, (
            skill.name,
            skill.progressive_errors,
        )


def test_builtin_root_carries_no_archives() -> None:
    # 整个 builtin/ 目录作为 PyInstaller datas 进安装包（见 python/build.py），所以躺在
    # 这里的导出压缩包会一并发到用户机器上。曾经有一份过期的 plugin-creator.zip 被这样
    # 带出去：内容与现行分册自相矛盾，还含早已删除的 manifest-v3.md。真源是各 skill 的
    # 目录，压缩包永远不是。
    builtin_root = Path(__file__).parent / "builtin"
    archives = sorted(
        path.name
        for path in builtin_root.rglob("*")
        if path.is_file() and path.suffix.lower() in {".zip", ".tar", ".gz", ".7z", ".rar"}
    )
    assert archives == [], f"builtin/ 下不该有压缩包，它们会被打进安装包：{archives}"


def test_plugin_creator_is_a_bounded_reference_hub() -> None:
    skill_dir = Path(__file__).parent / "builtin" / "plugin-creator"
    skill_file = skill_dir / "SKILL.md"
    content = skill_file.read_text(encoding="utf-8")
    parsed = parse_skill_full(content)

    assert parsed is not None
    assert 150 <= len(content.splitlines()) <= 220
    assert parsed.progressive is not None
    assert {resource.path for resource in parsed.progressive.resources} == {
        "architecture-quickstart.md",
        "sdk-reference.md",
        "manifest.md",
        "workspace-agent.md",
        "storage-files.md",
        "network-host-services.md",
        "worker-security.md",
        "agent-interactions.md",
        "external-data-ingress.md",
        "background-events.md",
        "delivery-troubleshooting.md",
        "windows-surfaces.md",
        "walkthrough.md",
        "chat-chip-drag.md",
    }
    assert all(resource.role == "reference" for resource in parsed.progressive.resources)
    assert all((skill_dir / resource.path).is_file() for resource in parsed.progressive.resources)


STABLEDGE_MODE_IDS = {"agent-lite", "agent-complex", "chat", "plan", "task", "focus", "subagents"}
STABLEDGE_TOPIC_PREFIXES = ("settings-", "capabilities-", "troubleshooting-")
STABLEDGE_REFERENCE_MAX_LINES = 350


def test_stabledge_manual_covers_modes_settings_and_troubleshooting() -> None:
    skill_dir = Path(__file__).parent / "builtin" / "stabledge"
    content = (skill_dir / "SKILL.md").read_text(encoding="utf-8")
    parsed = parse_skill_full(content)

    assert parsed is not None
    assert parsed.name == "stabledge"
    assert parsed.progressive is not None
    assert parsed.progressive_errors == []
    assert parsed.progressive.always == ["rules", "overview"]

    resources = parsed.progressive.resources
    assert resources
    assert all(resource.role == "reference" for resource in resources)
    assert all((skill_dir / resource.path).is_file() for resource in resources)
    on_disk = {f"references/{path.name}" for path in (skill_dir / "references").glob("*.md")}
    assert {resource.path for resource in resources} == on_disk

    section_ids = set(re.findall(r"^## .*\{#([a-z0-9-]+)\}\s*$", parsed.instructions, re.M))
    assert {"rules", "overview", "choose"} | STABLEDGE_MODE_IDS <= section_ids
    for prefix in STABLEDGE_TOPIC_PREFIXES:
        topic_ids = {section for section in section_ids if section.startswith(prefix)}
        assert topic_ids, prefix
        for section in topic_ids:
            assert f"references/{section}.md" in on_disk, section
    for mode in STABLEDGE_MODE_IDS:
        assert f"references/modes-{mode}.md" in on_disk, mode

    for resource in resources:
        lines = (skill_dir / resource.path).read_text(encoding="utf-8").splitlines()
        assert len(lines) <= STABLEDGE_REFERENCE_MAX_LINES, resource.path

    document, errors = build_progressive_document(
        parsed.instructions,
        parsed.progressive,
        "abc",
        skill_dir,
    )
    assert errors == []
    assert document is not None
    assert document.section_by_id("troubleshooting-chat-agent") is not None
