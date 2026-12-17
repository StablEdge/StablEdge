"""工具审批会话放行边界。"""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, patch

import pytest

from app.agent.services import tool_permissions
from app.agent.services.tool_permissions import ApprovalOutcome, ToolPermissionManager
from app.task_builder.constants import (
    normalize_shell_policy,
    shell_policy_allows_session,
    shell_policy_requires_approval,
)


def test_builder_shell_policy_defaults_to_strict_mode() -> None:
    assert normalize_shell_policy("auto") == "auto"
    assert normalize_shell_policy("once") == "once"
    assert normalize_shell_policy("always") == "always"
    assert normalize_shell_policy("invalid") == "always"
    assert shell_policy_requires_approval("auto") is False
    assert shell_policy_requires_approval("once") is True
    assert shell_policy_requires_approval("always") is True
    assert shell_policy_allows_session("once") is True
    assert shell_policy_allows_session("always") is False


def test_start_turn_drops_only_that_threads_approvals() -> None:
    manager = ToolPermissionManager()
    manager.add_session_approval("t1", "file_edit")
    manager.add_session_approval("t2", "file_edit")

    manager.start_turn("t1")

    assert not manager.is_session_approved("t1", "file_edit")
    assert manager.is_session_approved("t2", "file_edit")


@pytest.mark.asyncio
async def test_session_approval_is_recorded_only_when_allowed() -> None:
    manager = ToolPermissionManager()
    approval_id = "taskbuilder-1:shell_execute:call-1"
    with patch.object(
        tool_permissions,
        "dispatch",
        new=AsyncMock(),
    ):
        pending = asyncio.create_task(
            manager.request_approval(
                approval_id,
                "shell_execute",
                {"command": "pwd"},
                config={"metadata": {}},
                allow_session_wide=False,
            )
        )
        await asyncio.sleep(0)
        assert manager.submit_approval_with_tool(
            approval_id,
            True,
            tool_name="shell_execute",
            session_wide=True,
        )
        assert await pending is True

    assert not manager.is_session_approved("taskbuilder-1", "shell_execute")


@pytest.mark.asyncio
async def test_always_mode_ignores_existing_session_approval() -> None:
    manager = ToolPermissionManager()
    manager.add_session_approval("taskbuilder-1", "shell_execute")
    approval_id = "taskbuilder-1:shell_execute:call-2"
    dispatch = AsyncMock()
    with patch.object(tool_permissions, "dispatch", new=dispatch):
        pending = asyncio.create_task(
            manager.request_approval(
                approval_id,
                "shell_execute",
                {"command": "pwd"},
                config={"metadata": {}},
                allow_session_wide=False,
            )
        )
        await asyncio.sleep(0)
        dispatch.assert_awaited_once()
        assert manager.submit_approval(approval_id, False)
        assert await pending is False


@pytest.mark.asyncio
async def test_detailed_approval_distinguishes_rejection_from_timeout() -> None:
    manager = ToolPermissionManager()
    dispatch = AsyncMock()
    with patch.object(tool_permissions, "dispatch", new=dispatch):
        rejected = asyncio.create_task(
            manager.request_approval_outcome(
                "t1:rule_proposal:reject",
                "rule_proposal",
                {},
                config={"metadata": {}},
                timeout_seconds=1,
            )
        )
        await asyncio.sleep(0)
        assert manager.submit_approval("t1:rule_proposal:reject", False)
        assert await rejected is ApprovalOutcome.REJECTED

        timed_out = await manager.request_approval_outcome(
            "t1:rule_proposal:timeout",
            "rule_proposal",
            {},
            config={"metadata": {}},
            timeout_seconds=0.001,
        )
        assert timed_out is ApprovalOutcome.TIMEOUT


async def _ask(
    manager: ToolPermissionManager,
    session_key: str,
    call_id: str,
    *,
    turn_wide_allowed: bool = True,
) -> tuple[asyncio.Task[bool], str]:
    """发起一次审批请求并等它挂起；返回 (task, approval_id)。"""
    approval_id = f"t1:{session_key}:{call_id}"
    task = asyncio.create_task(
        manager.request_approval(
            approval_id,
            session_key,
            {},
            config={"metadata": {}},
            session_key=session_key,
            turn_wide_allowed=turn_wide_allowed,
        )
    )
    for _ in range(200):
        if approval_id in manager._pending:
            break
        await asyncio.sleep(0)
    return task, approval_id


@pytest.mark.asyncio
async def test_turn_wide_grant_covers_every_allowed_category() -> None:
    """「本轮全部允许」买断整轮：点一次之后别的类别不再弹卡（用户报的核心症状）。"""
    manager = ToolPermissionManager()
    dispatch = AsyncMock()
    with patch.object(tool_permissions, "dispatch", new=dispatch):
        first, approval_id = await _ask(manager, "file_edit", "c1")
        assert manager.submit_approval_with_tool(
            approval_id,
            True,
            tool_name="file_modify",
            session_wide=True,
            session_scope=tool_permissions.SESSION_SCOPE_TURN,
        )
        assert await first is True
        assert dispatch.await_count == 1

        # 完全不同的类别也直接放行，不再派发第二张卡。
        for idx, key in enumerate(("shell_execute", "skill", "plugin_workspace")):
            task, _ = await _ask(manager, key, f"c{idx + 2}")
            assert await task is True
        assert dispatch.await_count == 1


@pytest.mark.asyncio
async def test_turn_wide_grant_still_asks_for_excluded_categories() -> None:
    """装技能 / 插件 worker 会引入外部代码，总放行买不断它们。"""
    manager = ToolPermissionManager()
    manager.add_session_approval("t1", tool_permissions.TURN_WIDE_SESSION_KEY)
    dispatch = AsyncMock()
    with patch.object(tool_permissions, "dispatch", new=dispatch):
        task, approval_id = await _ask(manager, "skill_install", "c1", turn_wide_allowed=False)
        dispatch.assert_awaited_once()
        assert manager.submit_approval_with_tool(approval_id, False, tool_name="skill_install")
        assert await task is False


@pytest.mark.asyncio
async def test_turn_scope_degrades_to_category_when_not_eligible() -> None:
    """不可总放行的类别即便回传 turn 档，也只按自身类别记账，不写保留键。"""
    manager = ToolPermissionManager()
    with patch.object(tool_permissions, "dispatch", new=AsyncMock()):
        task, approval_id = await _ask(manager, "skill_install", "c1", turn_wide_allowed=False)
        assert manager.submit_approval_with_tool(
            approval_id,
            True,
            tool_name="skill_install",
            session_wide=True,
            session_scope=tool_permissions.SESSION_SCOPE_TURN,
        )
        assert await task is True

    assert manager.is_session_approved("t1", "skill_install")
    assert not manager.is_session_approved("t1", tool_permissions.TURN_WIDE_SESSION_KEY)


@pytest.mark.asyncio
async def test_request_event_carries_scope_hints_for_the_card() -> None:
    """确认卡靠这两个字段说明放行范围，不能悄悄不发。"""
    manager = ToolPermissionManager()
    dispatch = AsyncMock()
    with patch.object(tool_permissions, "dispatch", new=dispatch):
        task, approval_id = await _ask(manager, "file_edit", "c1")
        payload = dispatch.await_args.args[1]
        assert payload["session_key"] == "file_edit"
        assert payload["turn_wide_allowed"] is True
        manager.submit_approval_with_tool(approval_id, False)
        await task


def test_start_turn_also_drops_the_turn_wide_grant() -> None:
    """总放行同样只活一轮，下一轮重新确认。"""
    manager = ToolPermissionManager()
    manager.add_session_approval("t1", tool_permissions.TURN_WIDE_SESSION_KEY)

    manager.start_turn("t1")

    assert not manager.is_session_approved("t1", tool_permissions.TURN_WIDE_SESSION_KEY)
