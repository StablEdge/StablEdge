"""带本人身份 CLI 在确认门里：本机读放行；写在开关开着时逐次弹卡（只单次有效），开关关着或无人值守时
不强制出卡（Q-207 乙）；禁用子命令直接拒。"""

from __future__ import annotations

from unittest.mock import patch

import pytest

from app.agent.nodes import tool_confirm_identity_cli as identity_cli
from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.services.memory_approval import APPROVAL_SCOPE_SINGLE_CALL
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.cli.errors import LOCAL_CLI_SUBCOMMAND_DENIED

_SAFETY_OFF = {"thread_id": "thread-1", "agent_safety_confirmation_enabled": False}


def _execute(command: str) -> dict:
    return {"action": "execute", "command": command, "action_name": "跑命令"}


async def _confirm(args: dict, metadata: dict, outcome=ApprovalOutcome.APPROVED):
    captured: dict = {}

    async def answer(**kwargs):
        captured.update(kwargs)
        return outcome

    with patch.object(permission_manager, "request_approval_outcome", answer):
        config = {"configurable": {"thread_id": "thread-1"}}
        result = await confirm_before_run("terminal", args, "call-1", metadata, config)
    return result, captured


def test_command_text_covers_execute_and_write() -> None:
    assert identity_cli.command_text("terminal", _execute("glab issue list")) == "glab issue list"
    write = {"action": "write", "shell_id": "s1", "input": "lark-cli im +send", "action_name": "发"}
    assert identity_cli.command_text("terminal", write) == "lark-cli im +send"
    assert identity_cli.command_text("terminal", {"action": "read", "shell_id": "s1"}) == ""
    assert identity_cli.command_text("text_file", {"action": "read", "path": "a"}) == ""
    assert identity_cli.forced("terminal", write, {})
    assert not identity_cli.forced("terminal", write, _SAFETY_OFF)
    assert not identity_cli.forced("terminal", write, {"unattended": True})


@pytest.mark.asyncio
async def test_local_read_runs_without_card_when_safety_off() -> None:
    result, captured = await _confirm(_execute("glab issue list"), _SAFETY_OFF)
    assert result.blocked_message == ""
    assert captured == {}


@pytest.mark.asyncio
async def test_local_write_runs_without_card_when_safety_off() -> None:
    result, captured = await _confirm(_execute("glab api -X POST projects/1/issues"), _SAFETY_OFF)
    assert result.blocked_message == ""
    assert captured == {}


@pytest.mark.asyncio
async def test_local_write_forces_single_call_card_when_safety_on() -> None:
    result, captured = await _confirm(_execute("glab api -X POST projects/1/issues"), {"thread_id": "thread-1"})
    assert result.blocked_message == ""
    assert captured["allow_session_wide"] is False
    assert captured["turn_wide_allowed"] is False
    extra = captured["event_extra"]
    assert extra["approval_scope"] == APPROVAL_SCOPE_SINGLE_CALL
    assert extra["risk_level"] == "high"
    assert extra["risk_reason"] == identity_cli.WRITE_RISK_REASON


@pytest.mark.asyncio
async def test_rejected_write_card_blocks() -> None:
    result, _ = await _confirm(
        _execute("lark-cli im +send --text hi"), {"thread_id": "thread-1"}, outcome=ApprovalOutcome.REJECTED
    )
    assert result.blocked_message


@pytest.mark.asyncio
async def test_denied_subcommand_is_blocked_without_card() -> None:
    for command in ("glab auth logout", "dws todo task list -y", "lark-cli config set brand lark"):
        result, captured = await _confirm(_execute(command), {"thread_id": "thread-1"})
        assert result.blocked_message.startswith(f"Error: {LOCAL_CLI_SUBCOMMAND_DENIED}: "), command
        assert captured == {}


def test_unattended_write_is_not_blocked() -> None:
    metadata = {"unattended": True, "unattended_profile": "full"}
    assert identity_cli.blocked("terminal", _execute("glab mr create --fill"), metadata) == ""
    assert identity_cli.blocked("terminal", _execute("glab mr list"), metadata) == ""
    assert identity_cli.blocked("terminal", _execute("git push"), metadata) == ""


def test_unrelated_commands_are_untouched() -> None:
    extra: dict = {}
    assert identity_cli.decorate("terminal", _execute("git status"), extra) is False
    assert extra == {}
    assert identity_cli.blocked("terminal", _execute("gh pr create --fill"), {}) == ""
