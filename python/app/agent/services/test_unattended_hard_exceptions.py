"""无人值守 × 三个权限档 × 每种硬例外的策略裁决矩阵。

硬例外的分类与样例调用取自确认门的夹具 ``test_tool_confirm_task_mode_exceptions.HARD_EXCEPTIONS``，
两边同名同参，免得「有人在场」和「无人值守」各说各话。

- 浏览器登录态共享、专注模式高危命令：任何档、任何白名单都拒绝，回执带
  ``UNATTENDED_HARD_EXCEPTION_BLOCKED`` 与 kind；
- 其余硬例外维持现状（下表锁住），不属于硬例外的越界回执逐字不变。
"""

from __future__ import annotations

from typing import Any

import pytest

from app.agent.nodes.test_tool_confirm_task_mode_exceptions import HARD_EXCEPTIONS
from app.agent.services.focus_risk import FOCUS_MODE_METADATA_KEY
from app.agent.services.tool_protocol import BROWSER_TOOL, TERMINAL_TOOL
from app.agent.services.unattended_policy import (
    HARD_EXCEPTION_BROWSER_LOGIN_SHARING,
    HARD_EXCEPTION_FOCUS_HIGH_RISK_SHELL,
    META_UNATTENDED,
    META_UNATTENDED_ALLOWED_TOOLS,
    META_UNATTENDED_PROFILE,
    UNATTENDED_HARD_EXCEPTION_BLOCKED,
    UNATTENDED_HARD_EXCEPTION_KINDS,
    UNATTENDED_PROFILE_FULL,
    UNATTENDED_PROFILE_READ_ONLY,
    UNATTENDED_PROFILE_WORKSPACE_WRITE,
    decide_approval_from_metadata,
    unattended_blocked_message,
)

PROFILES = (UNATTENDED_PROFILE_READ_ONLY, UNATTENDED_PROFILE_WORKSPACE_WRITE, UNATTENDED_PROFILE_FULL)

#: 每种硬例外在 (read-only, workspace-write, full) 三档下的策略裁决（True = 守门放行）。
#: integration_commit / conversation_create / forced_skill_install 在 full 档放进门后由工具本体或
#: 宿主拒绝（apply_unattended / conversation_create_unattended / forced_confirm_*），这里锁的是门口。
EXPECTED: dict[str, tuple[bool, bool, bool]] = {
    "browser_login_sharing": (False, False, False),
    "focus_high_risk_shell": (False, False, False),
    "integration_commit": (False, False, True),
    "memory_write": (False, False, True),
    # 11-23 用户定：知识库写入在可写工作区 / 完全档自动执行，只读档照旧拦。
    "knowledge_write": (False, True, True),
    "conversation_create": (True, True, True),
    "rule_proposal": (False, False, False),
    "forced_skill_install": (False, False, True),
}

#: 新码只给这两类；其余硬例外沿用各自原有回执。
BLOCKED_KINDS = {
    "browser_login_sharing": HARD_EXCEPTION_BROWSER_LOGIN_SHARING,
    "focus_high_risk_shell": HARD_EXCEPTION_FOCUS_HIGH_RISK_SHELL,
}

#: 修复前的越界回执原文，逐字锁住。
LEGACY_BLOCKED_TEXT = (
    "Error: 无人值守模式下工具 file_create 不在本任务预声明的权限范围内，已拒绝执行。"
    "请改用白名单内的工具完成任务，或说明无法完成的原因。"
)


def _metadata(profile: str, allowed: list[str] | None = None, **extra: Any) -> dict[str, Any]:
    return {
        META_UNATTENDED: True,
        META_UNATTENDED_PROFILE: profile,
        META_UNATTENDED_ALLOWED_TOOLS: allowed or [],
        **extra,
    }


def test_matrix_covers_every_hard_exception_and_kinds_share_names() -> None:
    assert set(EXPECTED) == set(HARD_EXCEPTIONS)
    assert set(BLOCKED_KINDS.values()) == UNATTENDED_HARD_EXCEPTION_KINDS
    assert UNATTENDED_HARD_EXCEPTION_KINDS <= set(HARD_EXCEPTIONS)


@pytest.mark.parametrize("profile", PROFILES)
@pytest.mark.parametrize("card", sorted(EXPECTED))
def test_policy_decision_per_profile(card: str, profile: str) -> None:
    tool_name, args, extra, _patches, _single = HARD_EXCEPTIONS[card]
    decision = decide_approval_from_metadata(_metadata(profile, **extra), tool_name, dict(args))
    assert decision is EXPECTED[card][PROFILES.index(profile)], (card, profile)


@pytest.mark.parametrize("profile", PROFILES)
@pytest.mark.parametrize("card", sorted(BLOCKED_KINDS))
def test_explicit_allowlist_cannot_unlock_blocked_kinds(card: str, profile: str) -> None:
    tool_name, args, extra, _patches, _single = HARD_EXCEPTIONS[card]
    metadata = _metadata(profile, [tool_name], **extra)
    assert decide_approval_from_metadata(metadata, tool_name, dict(args)) is False, (card, profile)


@pytest.mark.parametrize("card", sorted(BLOCKED_KINDS))
def test_blocked_kinds_get_distinct_receipt(card: str) -> None:
    tool_name, args, extra, _patches, _single = HARD_EXCEPTIONS[card]
    message = unattended_blocked_message(tool_name, dict(args), _metadata(UNATTENDED_PROFILE_FULL, **extra))
    assert message.startswith(f"Error: [{UNATTENDED_HARD_EXCEPTION_BLOCKED}] kind={BLOCKED_KINDS[card]} ")
    assert tool_name in message


def test_login_sharing_off_is_blocked_too() -> None:
    args = {"action": "set_login_sharing", "enabled": False}
    assert decide_approval_from_metadata(_metadata(UNATTENDED_PROFILE_FULL), BROWSER_TOOL, args) is False


def test_legacy_receipt_is_byte_identical() -> None:
    assert unattended_blocked_message("file_create") == LEGACY_BLOCKED_TEXT
    call = {"path": "/ws/a.txt", "content": "x"}
    metadata = _metadata(UNATTENDED_PROFILE_READ_ONLY)
    assert unattended_blocked_message("file_create", call, metadata) == LEGACY_BLOCKED_TEXT


@pytest.mark.parametrize("card", sorted(set(HARD_EXCEPTIONS) - set(BLOCKED_KINDS)))
def test_other_hard_exceptions_keep_their_receipts(card: str) -> None:
    tool_name, args, extra, _patches, _single = HARD_EXCEPTIONS[card]
    message = unattended_blocked_message(tool_name, dict(args), _metadata(UNATTENDED_PROFILE_READ_ONLY, **extra))
    assert UNATTENDED_HARD_EXCEPTION_BLOCKED not in message, card


def test_high_risk_command_outside_focus_mode_keeps_profile_rules() -> None:
    args = dict(HARD_EXCEPTIONS["focus_high_risk_shell"][1])
    assert decide_approval_from_metadata(_metadata(UNATTENDED_PROFILE_FULL), TERMINAL_TOOL, args) is True
    assert decide_approval_from_metadata(_metadata(UNATTENDED_PROFILE_READ_ONLY), TERMINAL_TOOL, args) is False
    message = unattended_blocked_message(TERMINAL_TOOL, args, _metadata(UNATTENDED_PROFILE_READ_ONLY))
    assert UNATTENDED_HARD_EXCEPTION_BLOCKED not in message


def test_low_risk_command_in_focus_mode_keeps_profile_rules() -> None:
    args = {"action": "execute", "command": "git status", "action_name": "查看状态"}
    metadata = _metadata(UNATTENDED_PROFILE_FULL, **{FOCUS_MODE_METADATA_KEY: True})
    assert decide_approval_from_metadata(metadata, TERMINAL_TOOL, args) is True
