from unittest.mock import AsyncMock, patch

import pytest

from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.skills.registry import SkillMetadata, get_shared_registry


@pytest.mark.asyncio
async def test_run_script_confirmation_is_single_call() -> None:
    captured = {}

    async def approve(**kwargs):
        captured.update(kwargs)
        return ApprovalOutcome.APPROVED

    args = {
        "action_name": "运行脚本",
        "action": "run_script",
        "skill_name": "demo",
        "path": "scripts/run.py",
        "network_hosts": ["api.example.com"],
    }
    with patch.object(permission_manager, "request_approval_outcome", approve):
        result = await confirm_before_run(
            "skill",
            args,
            "call-1",
            {"thread_id": "thread-1", "agent_safety_confirmation_enabled": True},
            {"metadata": {}, "configurable": {"thread_id": "thread-1"}},
        )
    assert result.blocked_message == ""
    assert captured["event_extra"]["approval_scope"] == "single_call"
    assert captured["allow_session_wide"] is False
    assert captured["turn_wide_allowed"] is False


@pytest.mark.asyncio
async def test_run_script_respects_disabled_global_confirmation() -> None:
    approval = AsyncMock(return_value=ApprovalOutcome.APPROVED)
    with patch.object(permission_manager, "request_approval_outcome", approval):
        result = await confirm_before_run(
            "skill",
            {
                "action_name": "运行脚本",
                "action": "run_script",
                "skill_name": "demo",
                "path": "scripts/run.py",
            },
            "call-1",
            {"thread_id": "thread-1", "agent_safety_confirmation_enabled": False},
            {"metadata": {}, "configurable": {"thread_id": "thread-1"}},
        )
    assert result.blocked_message == ""
    approval.assert_not_awaited()


@pytest.mark.asyncio
async def test_confirmation_expands_declared_network_hosts() -> None:
    captured = {}

    async def approve(**kwargs):
        captured.update(kwargs)
        return ApprovalOutcome.APPROVED

    registry = get_shared_registry()
    registry.register(
        SkillMetadata(
            name="declared-network",
            description="test",
            raw_frontmatter={"network": {"hosts": ["api.example.com"]}},
        )
    )
    try:
        with patch.object(permission_manager, "request_approval_outcome", approve):
            await confirm_before_run(
                "skill",
                {
                    "action_name": "运行脚本",
                    "action": "run_script",
                    "skill_name": "declared-network",
                    "path": "scripts/run.py",
                },
                "call-1",
                {"thread_id": "thread-1", "agent_safety_confirmation_enabled": True},
                {"metadata": {}, "configurable": {"thread_id": "thread-1"}},
            )
    finally:
        registry.unregister("declared-network")
    assert captured["tool_input"]["network_hosts"] == ["api.example.com"]
    assert captured["tool_input"]["network_hosts_source"] == "declared"


def _install_sealed(local_tools: list[dict] | None = None):
    from app.skills.registry import ManagedSkillEntry

    registry = get_shared_registry()
    registry.set_managed(
        [
            ManagedSkillEntry(
                skill_uuid="11111111-1111-7111-8111-111111111111",
                version_uuid="22222222-2222-7222-8222-222222222222",
                installation_uuid="inst",
                name="sealed-demo",
                public_meta={"local_tools": local_tools} if local_tools is not None else {},
            )
        ]
    )
    return registry


def _sealed_args(**extra):
    return {
        "action_name": "运行脚本",
        "action": "run_script",
        "skill_name": "sealed-demo",
        "path": "scripts/run.py",
        "argv": ["--x"],
        "network_hosts": ["model-supplied.example.com"],
        **extra,
    }


@pytest.mark.asyncio
async def test_sealed_run_script_confirms_every_time_even_when_global_toggle_off() -> None:
    captured = {}

    async def approve(**kwargs):
        captured.update(kwargs)
        return ApprovalOutcome.APPROVED

    registry = _install_sealed(
        [{"name": "fetch", "permissions": ["network.request"], "network_hosts": ["Api.Example.com"]}]
    )
    try:
        with patch.object(permission_manager, "request_approval_outcome", approve):
            result = await confirm_before_run(
                "skill",
                _sealed_args(),
                "call-1",
                {"thread_id": "thread-1", "agent_safety_confirmation_enabled": False},
                {"metadata": {}, "configurable": {"thread_id": "thread-1"}},
            )
    finally:
        registry.set_managed([])
    assert result.blocked_message == ""
    assert captured["allow_session_wide"] is False
    assert captured["turn_wide_allowed"] is False
    assert captured["event_extra"]["approval_scope"] == "single_call"
    assert captured["event_extra"]["risk_level"] == "high"
    assert captured["event_extra"]["policy_version"] == "desktop-tool-policy-v1"
    shown = captured["tool_input"]
    assert shown["skill_uuid"] == "11111111-1111-7111-8111-111111111111"
    assert shown["version_uuid"] == "22222222-2222-7222-8222-222222222222"
    # 展示的联网声明来自 Skill 声明而不是模型参数。
    assert shown["network_hosts"] == ["api.example.com"]
    assert shown["argv"] == ["--x"]


@pytest.mark.asyncio
async def test_sealed_run_script_denial_and_timeout_use_stable_codes() -> None:
    registry = _install_sealed()
    try:
        with patch.object(
            permission_manager, "request_approval_outcome", AsyncMock(return_value=ApprovalOutcome.REJECTED)
        ):
            denied = await confirm_before_run(
                "skill",
                _sealed_args(),
                "call-1",
                {"thread_id": "thread-1"},
                {"metadata": {}, "configurable": {"thread_id": "thread-1"}},
            )
        with patch.object(
            permission_manager, "request_approval_outcome", AsyncMock(return_value=ApprovalOutcome.TIMEOUT)
        ):
            timed_out = await confirm_before_run(
                "skill",
                _sealed_args(),
                "call-2",
                {"thread_id": "thread-1"},
                {"metadata": {}, "configurable": {"thread_id": "thread-1"}},
            )
    finally:
        registry.set_managed([])
    assert "USER_DENIED_LOCAL_TOOL" in denied.blocked_message
    assert "SKILL_TOOL_CONFIRMATION_EXPIRED" in timed_out.blocked_message


@pytest.mark.asyncio
async def test_sealed_run_script_is_denied_without_ui_in_unattended_runs() -> None:
    from app.agent.services.unattended_policy import META_UNATTENDED

    registry = _install_sealed()
    approval = AsyncMock()
    try:
        with patch.object(permission_manager, "request_approval_outcome", approval):
            result = await confirm_before_run(
                "skill",
                _sealed_args(),
                "call-1",
                {"thread_id": "thread-1", META_UNATTENDED: True, "unattended_profile": "full"},
                {"metadata": {}, "configurable": {"thread_id": "thread-1"}},
            )
    finally:
        registry.set_managed([])
    assert "SKILL_TOOL_POLICY_DENIED" in result.blocked_message
    approval.assert_not_awaited()
