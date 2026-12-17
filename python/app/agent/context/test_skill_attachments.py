from __future__ import annotations

from pathlib import Path

from app.agent.context.skill_attachments import build_skill_attachments
from app.skills.loader import compute_dir_hash, parse_skill_metadata
from app.skills.registry import ManagedSkillEntry, SkillRegistry


def test_compact_restores_cover_and_valid_sections_without_protected_paths(tmp_path: Path) -> None:
    root = tmp_path / "demo"
    root.mkdir()
    content = (
        "---\nname: demo\ndescription: demo\n"
        "progressive:\n  always: [safety]\n---\n"
        "## Safety {#safety}\nalways\n"
        "## Packing {#packing}\npacking details"
    )
    (root / "SKILL.md").write_text(content, encoding="utf-8")
    skill = parse_skill_metadata(content)
    assert skill is not None
    skill.source_path = str(root)
    skill.dir_hash = compute_dir_hash(root)
    registry = SkillRegistry()
    registry.register(skill)
    attachments = build_skill_attachments(
        [],
        registry,
        {
            "demo": {
                "skill_name": "demo",
                "fingerprint": skill.dir_hash,
                "loaded_section_ids": ["packing"],
                "last_used_at": 1.0,
                "is_fork": False,
            }
        },
    )

    content = str(attachments[0].content)
    assert "packing details" in content
    assert "always" in content
    assert "Use `skill(action='read_section'" in content
    assert str(root) not in content


def test_compact_restores_legacy_skill_body_as_message_context(tmp_path: Path) -> None:
    root = tmp_path / "legacy"
    root.mkdir()
    body = "---\nname: legacy\ndescription: legacy\n---\nlegacy instructions"
    (root / "SKILL.md").write_text(body, encoding="utf-8")
    skill = parse_skill_metadata(body)
    assert skill is not None
    skill.source_path = str(root)
    skill.dir_hash = compute_dir_hash(root)
    registry = SkillRegistry()
    registry.register(skill)

    attachments = build_skill_attachments(
        [],
        registry,
        {
            "legacy": {
                "skill_name": "legacy",
                "fingerprint": skill.dir_hash,
                "loaded_section_ids": [],
                "last_used_at": 1.0,
                "is_fork": False,
            }
        },
    )

    content = str(attachments[0].content)
    assert "legacy instructions" in content
    assert "message context, not system-prompt content" in content


def test_compact_drops_stale_fingerprint_and_fork(tmp_path: Path) -> None:
    attachments = build_skill_attachments(
        [],
        SkillRegistry(),
        {
            "demo": {
                "skill_name": "demo",
                "fingerprint": "stale",
                "loaded_section_ids": ["packing"],
                "last_used_at": 1.0,
                "is_fork": True,
            }
        },
    )
    assert attachments == []


def test_compact_skips_sealed_skills_instead_of_reading_local_body() -> None:
    registry = SkillRegistry()
    registry.set_managed(
        [
            ManagedSkillEntry(
                skill_uuid="11111111-1111-7111-8111-111111111111",
                version_uuid="22222222-2222-7222-8222-222222222222",
                installation_uuid="inst-1",
                name="sealed-demo",
                description="remote only",
                public_meta={},
            )
        ]
    )
    attachments = build_skill_attachments(
        [],
        registry,
        {
            "sealed-demo": {
                "skill_name": "sealed-demo",
                "fingerprint": "",
                "loaded_section_ids": ["packing"],
                "last_used_at": 1.0,
                "is_fork": False,
            }
        },
    )

    assert attachments == []
