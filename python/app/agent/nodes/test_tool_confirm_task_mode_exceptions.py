"""硬例外卡：对话页「任务」档里关掉安全确认、又已记下「本轮全部允许」与同类放行，仍然每次弹卡。

与 `test_tool_confirm_task_mode` 配对：那边证明受开关管的卡在任务档能被关掉 / 买断，这边证明
修复没有顺带把不该看开关、不该被本轮放行买断的卡放掉。普通 Agent 对话作对照组。
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.agent.nodes.task_mode_card_testing import (
    ANSWER_DENY,
    MODE_AGENT,
    MODE_TASK,
    THREAD_ID,
    CardRecorder,
    metadata_for,
)
from app.agent.services.file_approval import session_approval_key
from app.agent.services.focus_risk import FOCUS_MODE_METADATA_KEY
from app.agent.services.memory_approval import APPROVAL_SCOPE_SINGLE_CALL
from app.agent.services.tool_permissions import TURN_WIDE_SESSION_KEY
from app.agent.services.tool_protocol import BROWSER_TOOL, CONVERSATION_TOOL, MEMORY_TOOL, TERMINAL_TOOL
from app.knowledge.constants import KNOWLEDGE_TOOL_NAME
from app.skills.constants import SKILL_INSTALL_TOOL_NAME
from app.tools import skill_install
from app.tools.delegate_constants import SUBAGENT_ACTION_INTEGRATION_APPLY, SUBAGENT_TOOL_NAME
from app.tools.rule_proposal_constants import RULE_PROPOSAL_TOOL_NAME

MODES = (MODE_TASK, MODE_AGENT)
CONFIRM = "app.agent.nodes.tool_confirm"
PREVIEW_TOKEN = "preview-forced"
FORCED_RISK_CODE = "needs_admin"


class _InstallService:
    async def register_approval(self, payload: dict[str, Any]) -> dict[str, Any]:
        return {"registered": True}


def _forced_install_preview() -> dict[str, Any]:
    return {
        "source": {"type": "local_directory", "path": "C:/demo"},
        "source_type": "local_directory",
        "source_trust": "local",
        "source_hash": "abcdef1234567890",
        "risks": [],
        "candidates": [
            {
                "candidate_id": "c1",
                "candidate_hash": "h1",
                "metadata": {"name": "demo"},
                "files": [],
                "risks": [{"code": FORCED_RISK_CODE, "level": "high", "message": "m"}],
            }
        ],
    }


def _no_patches(stack: ExitStack) -> None:
    return None


def _integration_patches(stack: ExitStack) -> None:
    stack.enter_context(patch("app.tools.delegate_branch.commit_blocked", AsyncMock(return_value=None)))


def _knowledge_patches(stack: ExitStack) -> None:
    card = ({"action_name": "更新知识库文档", "title": "周报"}, "")
    stack.enter_context(patch(f"{CONFIRM}.prepare_knowledge_approval", AsyncMock(return_value=card)))


def _rule_proposal_patches(stack: ExitStack) -> None:
    stack.enter_context(patch(f"{CONFIRM}.prepare_rule_proposal", AsyncMock(return_value=MagicMock())))
    stack.enter_context(patch(f"{CONFIRM}.rule_proposal_display", return_value={"action_name": "规则提案"}))
    stack.enter_context(patch(f"{CONFIRM}.build_rule_proposal_attestation", return_value=MagicMock(receipt={})))
    proxy = stack.enter_context(patch(f"{CONFIRM}.RustSecurityProxy"))
    proxy.return_value.rule_proposal_decide = AsyncMock(return_value={})


def _install_patches(stack: ExitStack) -> None:
    skill_install._PREVIEW_APPROVAL_CACHE[PREVIEW_TOKEN] = _forced_install_preview()
    stack.callback(skill_install._PREVIEW_APPROVAL_CACHE.pop, PREVIEW_TOKEN, None)
    stack.enter_context(patch.object(skill_install, "_service", lambda: _InstallService()))


#: (工具名, 参数, 额外 metadata, 补丁, 是否只许单次放行)。
HARD_EXCEPTIONS: dict[str, tuple[str, dict[str, Any], dict[str, Any], Any, bool]] = {
    "memory_write": (
        MEMORY_TOOL,
        {"action": "append", "scope": "project", "note": "部署前先跑冒烟", "tags": ["ops"]},
        {},
        _no_patches,
        True,
    ),
    "knowledge_write": (
        KNOWLEDGE_TOOL_NAME,
        {"action": "update", "object_uuid": "a" * 32, "content": "新正文", "action_name": "更新知识库"},
        {},
        _knowledge_patches,
        True,
    ),
    "browser_login_sharing": (
        BROWSER_TOOL,
        {"action": "set_login_sharing", "enabled": True},
        {},
        _no_patches,
        True,
    ),
    "focus_high_risk_shell": (
        TERMINAL_TOOL,
        {"action": "execute", "command": "git reset --hard HEAD", "action_name": "回退工作区"},
        {FOCUS_MODE_METADATA_KEY: True},
        _no_patches,
        True,
    ),
    "conversation_create": (
        CONVERSATION_TOOL,
        {"action": "create", "title": "整理纪要", "message": "把会议纪要整理成待办"},
        {},
        _no_patches,
        True,
    ),
    "integration_commit": (
        SUBAGENT_TOOL_NAME,
        {"action": SUBAGENT_ACTION_INTEGRATION_APPLY, "commit": True},
        {},
        _integration_patches,
        True,
    ),
    "rule_proposal": (
        RULE_PROPOSAL_TOOL_NAME,
        {"action": "propose", "rule": "禁止推送 main"},
        {},
        _rule_proposal_patches,
        True,
    ),
    "forced_skill_install": (
        SKILL_INSTALL_TOOL_NAME,
        {
            "action": "commit",
            "action_name": "安装技能",
            "preview_token": PREVIEW_TOKEN,
            "candidate_id": "c1",
            "candidate_hash": "h1",
        },
        {},
        _install_patches,
        True,
    ),
}


def _granted_recorder(tool_name: str) -> CardRecorder:
    """本轮已点过「本轮全部允许」，同类也已放行过。"""
    recorder = CardRecorder(answer=ANSWER_DENY)
    recorder.manager.add_session_approval(THREAD_ID, TURN_WIDE_SESSION_KEY)
    recorder.manager.add_session_approval(THREAD_ID, session_approval_key(tool_name))
    return recorder


@pytest.fixture(autouse=True)
def _clean_install_cache() -> Iterator[None]:
    yield
    skill_install._PREVIEW_APPROVAL_CACHE.pop(PREVIEW_TOKEN, None)


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("card", sorted(HARD_EXCEPTIONS))
async def test_hard_exception_cards_ignore_safety_off_and_turn_grants(mode: str, card: str) -> None:
    tool_name, args, extra, apply_patches, single_call = HARD_EXCEPTIONS[card]
    recorder = _granted_recorder(tool_name)
    metadata = metadata_for(mode, safety=False, **extra)
    with ExitStack() as stack:
        apply_patches(stack)
        for call_id in ("c1", "c2"):
            assert await recorder.run(tool_name, dict(args), metadata, call_id) != "", card
    assert len(recorder.cards) == 2, card
    for event in recorder.cards:
        assert event["turn_wide_allowed"] is False, card
        if single_call:
            assert event.get("approval_scope") == APPROVAL_SCOPE_SINGLE_CALL, card
