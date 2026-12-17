from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.agent.services.file_approval import requires_agent_safety_confirmation
from app.agent.services.unattended_policy import (
    UNATTENDED_PROFILE_FULL,
    UNATTENDED_PROFILE_WORKSPACE_WRITE,
    is_tool_allowed_unattended,
)
from app.skills.constants import SKILL_INSTALL_TOOL_NAME
from app.tools import skill_install
from app.tools.skill_install import SkillInstallToolInput, build_skill_install_approval_input


def test_skill_install_schema_exposes_two_phase_contract() -> None:
    schema = SkillInstallToolInput.model_json_schema()

    assert schema["properties"]["action"]["enum"] == ["preview", "commit"]
    assert "preview_token" in schema["properties"]
    assert "candidate_id" in schema["properties"]
    assert "candidate_hash" in schema["properties"]


def test_skill_install_source_accepts_structured_object() -> None:
    parsed = SkillInstallToolInput.model_validate(
        {
            "action_name": "预览技能",
            "action": "preview",
            "source": {"type": "local_zip", "path": "C:/tmp/demo.zip"},
        }
    )

    assert parsed.source is not None
    assert parsed.source.type == "local_zip"
    assert parsed.source.path == "C:/tmp/demo.zip"


def test_skill_install_source_normalizes_json_string_from_provider() -> None:
    parsed = SkillInstallToolInput.model_validate(
        {
            "action_name": "预览技能",
            "action": "preview",
            "source": '{"type":"local_zip","path":"C:/tmp/demo.zip"}',
        }
    )

    assert parsed.source is not None
    assert parsed.source.type == "local_zip"
    assert parsed.source.path == "C:/tmp/demo.zip"


@pytest.mark.parametrize("source", ["plain text", "[1, 2, 3]"])
def test_skill_install_source_rejects_non_object_strings(source: str) -> None:
    with pytest.raises(ValidationError):
        SkillInstallToolInput.model_validate(
            {
                "action_name": "预览技能",
                "action": "preview",
                "source": source,
            }
        )


def test_only_commit_requires_agent_safety_confirmation() -> None:
    assert not requires_agent_safety_confirmation(
        SKILL_INSTALL_TOOL_NAME,
        {"action": "preview"},
        enabled=True,
    )
    assert requires_agent_safety_confirmation(
        SKILL_INSTALL_TOOL_NAME,
        {"action": "commit"},
        enabled=True,
    )
    assert not requires_agent_safety_confirmation(
        SKILL_INSTALL_TOOL_NAME,
        {"action": "commit"},
        enabled=False,
    )


def test_unattended_requires_full_profile_or_explicit_allowlist() -> None:
    assert not is_tool_allowed_unattended(
        SKILL_INSTALL_TOOL_NAME,
        UNATTENDED_PROFILE_WORKSPACE_WRITE,
        [],
    )
    assert is_tool_allowed_unattended(
        SKILL_INSTALL_TOOL_NAME,
        UNATTENDED_PROFILE_FULL,
        [],
    )
    assert is_tool_allowed_unattended(
        SKILL_INSTALL_TOOL_NAME,
        UNATTENDED_PROFILE_WORKSPACE_WRITE,
        [SKILL_INSTALL_TOOL_NAME],
    )


def test_commit_approval_uses_cached_preview_without_token() -> None:
    skill_install._PREVIEW_APPROVAL_CACHE["secret-token"] = {
        "source": {"type": "https_archive", "url": "https://example.com/skill.zip"},
        "source_type": "https_archive",
        "source_trust": "third_party",
        "source_hash": "1234567890abcdef",
        "risks": [],
        "candidates": [
            {
                "candidate_id": "candidate-1",
                "candidate_hash": "abcdef1234567890",
                "metadata": {"name": "example-skill"},
                "files": [{"path": "SKILL.md", "size": 42}],
                "risks": [],
            }
        ],
    }
    summary = build_skill_install_approval_input(
        {
            "action": "commit",
            "action_name": "安装 example-skill",
            "preview_token": "secret-token",
            "candidate_id": "candidate-1",
        }
    )

    assert summary["source"]["url"] == "https://example.com/skill.zip"
    assert summary["candidate"]["name"] == "example-skill"
    assert summary["candidate"]["files"] == [{"path": "SKILL.md", "size": 42}]
    assert "preview_token" not in summary
    assert "secret-token" not in str(summary)
    skill_install._PREVIEW_APPROVAL_CACHE.clear()
