from __future__ import annotations

from app.skills.local_tool_policy import (
    POLICY_VERSION,
    RISK_DESTRUCTIVE,
    RISK_HIGH,
    LocalToolAssessment,
    assess_run_script,
    confirmation_display,
    declared_network_hosts,
)
from app.skills.registry import ManagedSkillEntry, SkillMetadata

SKILL = "11111111-1111-7111-8111-111111111111"
VERSION = "22222222-2222-7222-8222-222222222222"


def _sealed(local_tools: list[dict] | None) -> SkillMetadata:
    return SkillMetadata.from_managed(
        ManagedSkillEntry(
            skill_uuid=SKILL,
            version_uuid=VERSION,
            installation_uuid="inst",
            name="sealed-demo",
            public_meta={"local_tools": local_tools} if local_tools is not None else {},
        )
    )


def test_run_script_is_at_least_high_even_without_declarations() -> None:
    assessment = assess_run_script(_sealed(None), path="scripts/run.py", argv=[])
    assert assessment.effective_risk == RISK_HIGH
    assert assessment.requires_confirmation
    assert not assessment.allows_session_scope
    assert "process.execute" in assessment.permissions


def test_unknown_permissions_and_destructive_argv_escalate_never_downgrade() -> None:
    skill = _sealed([{"name": "x", "permissions": ["filesystem.read.workspace", "something.custom"]}])
    assessment = assess_run_script(skill, path="scripts/run.py", argv=["--dry-run"])
    assert assessment.effective_risk == RISK_DESTRUCTIVE
    assert assessment.unknown_permissions == ("something.custom",)
    assert "unknown_permission" in assessment.escalations

    low_only = _sealed([{"name": "x", "permissions": ["filesystem.read.workspace"]}])
    assert assess_run_script(low_only, path="scripts/run.py", argv=[]).effective_risk == RISK_HIGH
    destructive = assess_run_script(low_only, path="scripts/run.py", argv=["rm", "-rf", "/tmp/x"])
    assert destructive.effective_risk == RISK_DESTRUCTIVE
    assert "destructive_argv" in destructive.escalations


def test_declared_network_hosts_follow_host_normalization() -> None:
    skill = _sealed(
        [
            {"name": "a", "network_hosts": ["API.Example.com.", "api.example.com"]},
            {"name": "b", "network": {"hosts": ["Files.Example.org"]}},
            {"name": "c", "hosts": [42, " "]},
        ]
    )
    assert declared_network_hosts(skill) == ["api.example.com", "files.example.org"]


def test_confirmation_display_shows_identity_targets_and_scope() -> None:
    skill = _sealed([{"name": "up", "permissions": ["network.upload"], "network_hosts": ["u.example.com"]}])
    assessment = assess_run_script(skill, path="scripts/run.py", argv=["a", "b"])
    display = confirmation_display(skill, assessment, path="scripts/run.py", argv=["a", "b"], timeout_seconds=30)
    assert display["skill_uuid"] == SKILL and display["version_uuid"] == VERSION
    assert display["network_hosts"] == ["u.example.com"] and display["network_hosts_source"] == "declared"
    assert display["uploads_local_data"] is True
    assert display["approval_scope"] == "single_call"
    assert display["risk_level"] == RISK_HIGH
    assert display["policy_version"] == POLICY_VERSION
    assert display["argv_summary"] == "a b"


def test_assessment_scope_rules() -> None:
    medium = LocalToolAssessment("medium", ("network.request",), (), ())
    assert medium.allows_session_scope and not medium.requires_confirmation
    high = LocalToolAssessment("high", ("process.execute",), (), ())
    assert high.requires_confirmation and not high.allows_session_scope
