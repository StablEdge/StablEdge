from __future__ import annotations

from app.agent.services.skill_policy import extract_invoked_skills, resolve_tool_restrictions
from app.skills.constants import SKILL_ACTION_LOAD, SKILL_ACTION_READ_SECTION, SKILL_ACTION_SEARCH
from app.skills.registry import ManagedSkillEntry, SkillMetadata, SkillRegistry


def _registry() -> SkillRegistry:
    registry = SkillRegistry()
    registry.register(
        SkillMetadata(
            name="pptx",
            description="PPTX skill",
            source_path="/tmp/pptx",
            allowed_tools=["office_pptx"],
        )
    )
    return registry


def test_search_skill_call_has_no_session_side_effects() -> None:
    executed = [
        (
            None,
            {
                "tool_name": "skill",
                "success": True,
                "tool_input": {"action": SKILL_ACTION_SEARCH, "query": "pptx"},
                "output": "pptx",
            },
        )
    ]

    assert extract_invoked_skills(executed, _registry()) == {}
    assert resolve_tool_restrictions(executed, _registry()) == []


def test_load_skill_call_updates_invoked_and_allowed_tools() -> None:
    executed = [
        (
            None,
            {
                "tool_name": "skill",
                "success": True,
                "tool_input": {"action": SKILL_ACTION_LOAD, "skill_name": "pptx"},
                "output": "## Skill: pptx",
            },
        )
    ]

    invoked = extract_invoked_skills(executed, _registry())
    assert "pptx" in invoked
    assert invoked["pptx"]["loaded_section_ids"] == []
    assert "content" not in invoked["pptx"]
    assert resolve_tool_restrictions(executed, _registry()) == ["office_pptx"]


def test_batch_without_skill_load_keeps_the_accumulated_allowlist() -> None:
    # 授权集非空是审批闸与 plugin_worker 硬拦截的前提，普通工具批次不得把它抹掉。
    executed = [
        (
            None,
            {"tool_name": "plugin_workspace", "success": True, "tool_input": {}, "output": "{}"},
        )
    ]

    assert resolve_tool_restrictions(executed, _registry(), ["plugin_workspace"]) == ["plugin_workspace"]


def test_loading_another_skill_unions_onto_the_previous_allowlist() -> None:
    executed = [
        (
            None,
            {
                "tool_name": "skill",
                "success": True,
                "tool_input": {"action": SKILL_ACTION_LOAD, "skill_name": "pptx"},
                "output": "## Skill: pptx",
            },
        )
    ]

    assert resolve_tool_restrictions(executed, _registry(), ["plugin_workspace"]) == [
        "office_pptx",
        "plugin_workspace",
    ]


def test_legacy_skill_call_counts_as_load() -> None:
    executed = [
        (
            None,
            {
                "tool_name": "skill",
                "success": True,
                "tool_input": {"skill_name": "pptx"},
                "output": "legacy",
            },
        )
    ]

    assert "pptx" in extract_invoked_skills(executed, _registry())


def test_read_section_refreshes_mru_without_storing_body() -> None:
    current = extract_invoked_skills(
        [
            (
                None,
                {
                    "tool_name": "skill",
                    "success": True,
                    "tool_input": {"action": SKILL_ACTION_LOAD, "skill_name": "pptx"},
                    "output": "cover",
                },
            )
        ],
        _registry(),
    )
    executed = [
        (
            None,
            {
                "tool_name": "skill",
                "success": True,
                "tool_input": {
                    "action": SKILL_ACTION_READ_SECTION,
                    "skill_name": "pptx",
                    "section_id": "packing",
                },
                "output": "section body",
            },
        )
    ]

    updated = extract_invoked_skills(executed, _registry(), current)

    assert updated["pptx"]["loaded_section_ids"] == ["packing"]
    assert "content" not in updated["pptx"]


def test_fork_skill_never_enters_inline_runtime() -> None:
    registry = _registry()
    registry.register(SkillMetadata(name="forked", description="fork", context="fork"))
    executed = [
        (
            None,
            {
                "tool_name": "skill",
                "success": True,
                "tool_input": {"action": SKILL_ACTION_LOAD, "skill_name": "forked"},
                "output": "fork result",
            },
        )
    ]

    assert extract_invoked_skills(executed, registry) == {}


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


def test_sealed_skill_load_never_enters_invoked_runtime_but_still_adds_allowed_tools() -> None:
    registry = _sealed_registry(_registry())
    executed = [
        (
            None,
            {
                "tool_name": "skill",
                "success": True,
                "tool_input": {"action": SKILL_ACTION_LOAD, "skill_name": "sealed-demo"},
                "output": "STABLEDGE_ENCRYPTION_SKILL_V1:...",
            },
        ),
        (
            None,
            {
                "tool_name": "skill",
                "success": True,
                "tool_input": {"action": SKILL_ACTION_READ_SECTION, "skill_name": "sealed-demo", "heading": "用法"},
                "output": "STABLEDGE_ENCRYPTION_SKILL_V1:...",
            },
        ),
    ]

    assert extract_invoked_skills(executed, registry) == {}
    assert resolve_tool_restrictions(executed, registry) == ["read_file"]
