"""云盘写动作在无人值守运行里按档位放行（11-23 用户定）：只读档拒（白名单提不了档），可写工作区 / 完全档自动签证明。

11-23 从 test_knowledge_drive_write.py 拆出；夹具（租约、假后端、假网关）与常量沿用那边，不另抄一份。
"""

from __future__ import annotations

from unittest.mock import patch

import httpx
import pytest

from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.services.knowledge_approval import validate_knowledge_attestation
from app.agent.services.tool_permissions import permission_manager
from app.agent.services.unattended_policy import (
    UNATTENDED_PROFILE_FULL,
    UNATTENDED_PROFILE_READ_ONLY,
    UNATTENDED_PROFILE_WORKSPACE_WRITE,
    is_tool_allowed_unattended,
)
from app.knowledge.client import StorageClient
from app.knowledge.drive_constants import DRIVE_CLOUD_WRITE_ACTIONS
from app.tools.test_knowledge_drive_write import CALLS, THREAD, _backend, _Gateway
from app.tools.test_knowledge_drive_write import _lease as _lease  # autouse 夹具：导入即对本文件生效


def test_unattended_read_only_rejects_drive_writes_even_with_allowlist() -> None:
    # 11-23 用户定：只读档照旧拦（白名单提不了档），可写工作区 / 完全档放开。
    for action in DRIVE_CLOUD_WRITE_ACTIONS:
        for allow in ([], ["knowledge"], [f"knowledge.{action}"]):
            assert not is_tool_allowed_unattended("knowledge", UNATTENDED_PROFILE_READ_ONLY, allow, {"action": action})
            for profile in (UNATTENDED_PROFILE_WORKSPACE_WRITE, UNATTENDED_PROFILE_FULL):
                assert is_tool_allowed_unattended("knowledge", profile, allow, {"action": action})


@pytest.mark.asyncio
@pytest.mark.parametrize("action", sorted(CALLS))
async def test_unattended_drive_write_blocked_before_any_card(action: str) -> None:
    async def fail(**_kwargs):
        raise AssertionError("card must not be shown")

    gateway = _Gateway()
    with patch.object(permission_manager, "request_approval_outcome", fail):
        with patch("app.knowledge.drive_client._gateway", return_value=gateway):
            result = await confirm_before_run(
                "knowledge",
                CALLS[action],
                "call-1",
                {"thread_id": THREAD, "unattended": True, "unattended_profile": UNATTENDED_PROFILE_READ_ONLY},
                {},
            )
    assert "无人值守" in result.blocked_message and "云盘" in result.blocked_message
    assert result.knowledge_attestation is None
    assert not gateway.calls


@pytest.mark.asyncio
@pytest.mark.parametrize("profile", [UNATTENDED_PROFILE_WORKSPACE_WRITE, UNATTENDED_PROFILE_FULL])
@pytest.mark.parametrize("action", sorted(CALLS))
async def test_unattended_drive_write_is_auto_approved_by_profile(action: str, profile: str) -> None:
    """11-23：放开档不弹卡、不等人，签出的证明只在同档无人值守轮次里核得过。"""

    async def no_card(*_args, **_kwargs):
        raise AssertionError("无人值守不该弹卡等人")

    metadata = {"thread_id": THREAD, "unattended": True, "unattended_profile": profile}
    async with httpx.AsyncClient(transport=httpx.MockTransport(_backend)) as http:
        with (
            patch("app.knowledge.service.StorageClient", side_effect=lambda: StorageClient(http)),
            patch("app.knowledge.drive_client._gateway", return_value=_Gateway()),
            patch("app.agent.services.tool_permissions.dispatch", no_card),
        ):
            result = await confirm_before_run("knowledge", CALLS[action], "call-1", metadata, {"metadata": metadata})
    assert result.blocked_message == ""
    attestation = result.knowledge_attestation
    assert attestation is not None and attestation.decision_source == f"unattended:{profile}"
    raw = attestation.to_dict()
    check = {"tool_name": "knowledge", "tool_input": CALLS[action], "parent_thread_id": THREAD}
    assert validate_knowledge_attestation(raw, **check, metadata=metadata)
    assert not validate_knowledge_attestation(raw, **check)
