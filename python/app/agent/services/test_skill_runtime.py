from __future__ import annotations

from app.agent.services.skill_runtime import skill_runtime_payload, validate_skill_runtime
from app.api.agent.contracts import SkillRuntimeStateItem
from app.skills.registry import ManagedSkillEntry, SkillMetadata, SkillRegistry


def _registry() -> SkillRegistry:
    registry = SkillRegistry()
    registry.register(
        SkillMetadata(
            name="demo",
            description="demo",
            instructions="legacy body",
            dir_hash="current",
        )
    )
    registry.register(
        SkillMetadata(
            name="forked",
            description="forked",
            context="fork",
            dir_hash="fork",
        )
    )
    return registry


def test_runtime_validation_drops_stale_unknown_and_fork() -> None:
    validated = validate_skill_runtime(
        [
            SkillRuntimeStateItem(skill_name="demo", fingerprint="current", last_used_at=2),
            SkillRuntimeStateItem(skill_name="demo", fingerprint="stale", last_used_at=3),
            SkillRuntimeStateItem(skill_name="missing", fingerprint="x"),
            SkillRuntimeStateItem(skill_name="forked", fingerprint="fork"),
        ],
        _registry(),
    )

    assert list(validated) == ["demo"]
    assert validated["demo"]["fingerprint"] == "current"
    assert "content" not in validated["demo"]


def test_runtime_payload_is_content_free_and_recent_first() -> None:
    payload = skill_runtime_payload(
        {
            "old": {
                "skill_name": "old",
                "fingerprint": "a",
                "loaded_section_ids": [],
                "last_used_at": 1,
                "is_fork": False,
            },
            "new": {
                "skill_name": "new",
                "fingerprint": "b",
                "loaded_section_ids": ["packing"],
                "last_used_at": 2,
                "is_fork": False,
            },
        }
    )

    assert [item["skill_name"] for item in payload] == ["new", "old"]
    assert all("content" not in item for item in payload)


def _sealed_registry(registry: SkillRegistry) -> SkillRegistry:
    registry.set_managed(
        [
            ManagedSkillEntry(
                skill_uuid="11111111-1111-7111-8111-111111111111",
                version_uuid="22222222-2222-7222-8222-222222222222",
                installation_uuid="inst-1",
                name="sealed-demo",
                description="remote only",
                public_meta={"allowed_tools": ["read_file"]},
            )
        ]
    )
    return registry


def test_runtime_validation_drops_sealed_entries_instead_of_reading_local_body() -> None:
    """真机：sealed 条目 dir_hash 为空，旧客户端回传 fingerprint="" 会通过指纹比对，
    随后 load_progressive_document 抛 SealedSkillLocalAccessError 把 /agent/stream 打成 500。"""
    registry = _sealed_registry(_registry())

    validated = validate_skill_runtime(
        [
            SkillRuntimeStateItem(skill_name="sealed-demo", fingerprint="", last_used_at=5),
            SkillRuntimeStateItem(skill_name="demo", fingerprint="current", last_used_at=2),
        ],
        registry,
    )

    assert list(validated) == ["demo"]
