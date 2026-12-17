"""无人值守硬例外走完整条执行链（守门 → 确认门 → 审批入口）后的真实结果。

策略矩阵见 ``services/test_unattended_hard_exceptions.py``；这里证明三档里没有一档能让
登录态共享开关、专注高危命令真的跑起来，审批入口单独被调用时也拒绝，以及集成分支直接提交
仍由工具本体以 ``apply_unattended`` 停下、从不碰宿主的应用接口。
"""

from __future__ import annotations

import asyncio
import json
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.agent.nodes.test_tool_confirm_task_mode_exceptions import HARD_EXCEPTIONS
from app.agent.nodes.tool_node import _run_one
from app.agent.services import tool_permissions
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.agent.services.unattended_policy import (
    HARD_EXCEPTION_BROWSER_LOGIN_SHARING,
    HARD_EXCEPTION_FOCUS_HIGH_RISK_SHELL,
    META_UNATTENDED,
    META_UNATTENDED_ALLOWED_TOOLS,
    META_UNATTENDED_PROFILE,
    UNATTENDED_HARD_EXCEPTION_BLOCKED,
    UNATTENDED_PROFILE_FULL,
    UNATTENDED_PROFILE_READ_ONLY,
    UNATTENDED_PROFILE_WORKSPACE_WRITE,
)
from app.agent.subagents import create_default_registry
from app.primitives.tools import StructuredTool
from app.runtime.context import current_thread_id
from app.tools import delegate_branch
from app.tools.delegate import create_subagent_tool

PROFILES = (UNATTENDED_PROFILE_READ_ONLY, UNATTENDED_PROFILE_WORKSPACE_WRITE, UNATTENDED_PROFILE_FULL)
BLOCKED_KINDS = {
    "browser_login_sharing": HARD_EXCEPTION_BROWSER_LOGIN_SHARING,
    "focus_high_risk_shell": HARD_EXCEPTION_FOCUS_HIGH_RISK_SHELL,
}
THREAD_ID = "t-unattended"
RUN_TIMEOUT_SECONDS = 5
INTEGRATION = "integration_commit"


def _metadata(profile: str, allowed: list[str], extra: dict[str, Any]) -> dict[str, Any]:
    return {
        "agent_safety_confirmation_enabled": True,
        "thread_id": THREAD_ID,
        META_UNATTENDED: True,
        META_UNATTENDED_PROFILE: profile,
        META_UNATTENDED_ALLOWED_TOOLS: allowed,
        **extra,
    }


def _recording_tool(name: str, invoked: list[dict[str, Any]]) -> StructuredTool:
    async def _run(action: str, enabled: bool = False, command: str = "", action_name: str = "") -> str:
        invoked.append({"action": action, "enabled": enabled, "command": command})
        return "ok"

    return StructuredTool.from_function(coroutine=_run, name=name, description="fake")


async def _run(tool_name: str, args: dict[str, Any], tool: Any, metadata: dict[str, Any]) -> dict[str, Any]:
    call = {"name": tool_name, "id": "c1", "args": dict(args)}
    token = current_thread_id.set(THREAD_ID)
    try:
        _msg, result = await asyncio.wait_for(
            _run_one(call, {tool_name: tool}, asyncio.Semaphore(1), {"metadata": metadata}),
            timeout=RUN_TIMEOUT_SECONDS,
        )
    finally:
        current_thread_id.reset(token)
    return result


@pytest.fixture(autouse=True)
def _clean_manager() -> Any:
    permission_manager.reset_session()
    yield
    permission_manager.reset_session()


@pytest.mark.asyncio
@pytest.mark.parametrize("allowlisted", (False, True))
@pytest.mark.parametrize("profile", PROFILES)
@pytest.mark.parametrize("card", sorted(BLOCKED_KINDS))
async def test_blocked_kinds_never_execute(card: str, profile: str, allowlisted: bool) -> None:
    tool_name, args, extra, _patches, _single = HARD_EXCEPTIONS[card]
    invoked: list[dict[str, Any]] = []
    events: list[str] = []

    async def _capture(name: str, data: Any, **_kwargs) -> None:
        events.append(name)

    metadata = _metadata(profile, [tool_name] if allowlisted else [], extra)
    with patch.object(tool_permissions, "dispatch", _capture):
        result = await _run(tool_name, args, _recording_tool(tool_name, invoked), metadata)
    assert invoked == [], (card, profile, allowlisted)
    assert events == []
    assert result["success"] is False
    assert result["output"].startswith(f"Error: [{UNATTENDED_HARD_EXCEPTION_BLOCKED}] kind={BLOCKED_KINDS[card]} ")


@pytest.mark.asyncio
@pytest.mark.parametrize("profile", PROFILES)
@pytest.mark.parametrize("card", sorted(BLOCKED_KINDS))
async def test_approval_entry_rejects_blocked_kinds(card: str, profile: str) -> None:
    tool_name, args, extra, _patches, _single = HARD_EXCEPTIONS[card]
    config = {"metadata": _metadata(profile, [tool_name], extra)}
    outcome = await permission_manager.request_approval_outcome(
        approval_id=f"{THREAD_ID}:{tool_name}:c1", tool_name=tool_name, tool_input=dict(args), config=config
    )
    assert outcome is ApprovalOutcome.REJECTED, (card, profile)


@pytest.mark.asyncio
async def test_approval_entry_still_approves_in_profile_writes() -> None:
    config = {"metadata": _metadata(UNATTENDED_PROFILE_WORKSPACE_WRITE, [], {})}
    outcome = await permission_manager.request_approval_outcome(
        approval_id=f"{THREAD_ID}:file_create:c1",
        tool_name="file_create",
        tool_input={"path": "/ws/a.txt", "content": "x"},
        config=config,
    )
    assert outcome is ApprovalOutcome.APPROVED


def _subagent_tool() -> Any:
    return create_subagent_tool(MagicMock(), create_default_registry(), [], MagicMock())


@pytest.mark.asyncio
@pytest.mark.parametrize("profile", (UNATTENDED_PROFILE_READ_ONLY, UNATTENDED_PROFILE_WORKSPACE_WRITE))
async def test_integration_commit_is_stopped_at_the_gate_below_full(profile: str) -> None:
    tool_name, args, extra, _patches, _single = HARD_EXCEPTIONS[INTEGRATION]
    proxy = MagicMock(sandbox_apply=AsyncMock())
    with patch.object(delegate_branch, "_proxy", return_value=proxy):
        result = await _run(tool_name, args, _subagent_tool(), _metadata(profile, [], extra))
    assert result["success"] is False
    assert "无人值守" in result["output"]
    assert UNATTENDED_HARD_EXCEPTION_BLOCKED not in result["output"]
    proxy.sandbox_apply.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("commit", (True, False))
async def test_integration_apply_in_full_profile_returns_apply_unattended(commit: bool) -> None:
    tool_name, args, extra, _patches, _single = HARD_EXCEPTIONS[INTEGRATION]
    proxy = MagicMock(sandbox_apply=AsyncMock())
    metadata = _metadata(UNATTENDED_PROFILE_FULL, [], extra)
    with patch.object(delegate_branch, "_proxy", return_value=proxy):
        result = await _run(tool_name, {**args, "commit": commit}, _subagent_tool(), metadata)
    payload = json.loads(result["output"])
    assert payload["error"]["code"] == delegate_branch.ERR_APPLY_UNATTENDED
    proxy.sandbox_apply.assert_not_awaited()
