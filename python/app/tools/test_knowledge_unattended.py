"""知识库在无人值守运行里按档位放行（11-23 用户定）：判定、写入证明、确认门与经 tool_node 的端到端。

11-23 从 test_knowledge_tool.py 拆出；夹具（租约、假后端）与常量沿用那边，不另抄一份。
"""

from __future__ import annotations

import asyncio
import json
from unittest.mock import patch

import pytest

from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.nodes.tool_execution import execute_partitioned, partition_tool_calls
from app.agent.services.knowledge_approval import build_knowledge_attestation, validate_knowledge_attestation
from app.agent.services.tool_permissions import permission_manager
from app.agent.services.unattended_policy import (
    UNATTENDED_PROFILE_FULL,
    UNATTENDED_PROFILE_READ_ONLY,
    UNATTENDED_PROFILE_WORKSPACE_WRITE,
    is_tool_allowed_unattended,
)
from app.knowledge.fake_storage import DOC_UUID, FakeStorage
from app.tools.knowledge_tool import knowledge
from app.tools.test_knowledge_tool import THREAD, UPDATE, _fake_backend
from app.tools.test_knowledge_tool import _lease as _lease  # autouse 夹具：导入即对本文件生效


def test_unattended_rules() -> None:
    def allowed(action: str, profile: str, tools: list[str]) -> bool:
        return is_tool_allowed_unattended("knowledge", profile, tools, {"action": action})

    # 11-23 用户定：可写工作区 / 完全档放开，只读档照旧拦，白名单也提不了档。
    for action in ("update", "rename"):
        assert allowed(action, UNATTENDED_PROFILE_FULL, ["knowledge"])
        assert allowed(action, UNATTENDED_PROFILE_FULL, [])
        assert allowed(action, UNATTENDED_PROFILE_WORKSPACE_WRITE, [])
        assert not allowed(action, UNATTENDED_PROFILE_READ_ONLY, [])
        assert not allowed(action, UNATTENDED_PROFILE_READ_ONLY, ["knowledge", f"knowledge.{action}"])
    # 删除始终要人确认：登记之外的动作任何档、任何白名单都不自动放行。
    for action in ("delete", "drive_delete"):
        for profile in (UNATTENDED_PROFILE_READ_ONLY, UNATTENDED_PROFILE_WORKSPACE_WRITE, UNATTENDED_PROFILE_FULL):
            assert not allowed(action, profile, [])
            assert not allowed(action, profile, ["knowledge", f"knowledge.{action}"])
    assert allowed("create", UNATTENDED_PROFILE_READ_ONLY, ["knowledge"])
    # 11-23 用户定：新建文档按档放开（可写工作区 / 完全），只读档照旧只认任务白名单。
    assert allowed("create", UNATTENDED_PROFILE_FULL, [])
    assert allowed("create", UNATTENDED_PROFILE_WORKSPACE_WRITE, [])
    assert not allowed("create", UNATTENDED_PROFILE_READ_ONLY, [])
    assert not allowed("create", UNATTENDED_PROFILE_READ_ONLY, ["memory"])
    assert allowed("read", UNATTENDED_PROFILE_FULL, [])
    assert not allowed("read", UNATTENDED_PROFILE_READ_ONLY, [])
    # 11-23：可写工作区档能写就得能读（修改前必须先 read 全文）。
    assert allowed("read", UNATTENDED_PROFILE_WORKSPACE_WRITE, [])


def test_unattended_attestation_must_match_the_running_profile() -> None:
    """11-23：无人值守证明只在同档的无人值守轮次里有效；有人在场的证明也不能拿到无人值守里用。"""
    ww = {"unattended": True, "unattended_profile": UNATTENDED_PROFILE_WORKSPACE_WRITE}
    full = {"unattended": True, "unattended_profile": UNATTENDED_PROFILE_FULL}
    read_only = {"unattended": True, "unattended_profile": UNATTENDED_PROFILE_READ_ONLY}
    identity = {"approval_id": "a", "tool_name": "knowledge", "tool_input": UPDATE, "parent_thread_id": THREAD}
    raw = build_knowledge_attestation(**identity, tool_call_id="c", metadata=ww).to_dict()
    assert raw["decision_source"] == "unattended:workspace-write"
    check = {"tool_name": "knowledge", "tool_input": UPDATE, "parent_thread_id": THREAD}
    assert validate_knowledge_attestation(raw, **check, metadata=ww)
    assert not validate_knowledge_attestation(raw, **check, metadata=full)
    assert not validate_knowledge_attestation(raw, **check, metadata=read_only)
    assert not validate_knowledge_attestation(raw, **check)
    user = build_knowledge_attestation(**identity, tool_call_id="c").to_dict()
    assert not validate_knowledge_attestation(user, **check, metadata=ww)
    denied = build_knowledge_attestation(**identity, tool_call_id="c", metadata=read_only).to_dict()
    assert not validate_knowledge_attestation(denied, **check, metadata=read_only)


@pytest.mark.asyncio
async def test_unattended_update_is_blocked_before_any_card() -> None:
    async def fail(**_kwargs):
        raise AssertionError("card must not be shown")

    # 11-23：只读档照旧拦（原用例是 full 档，现 full 档已放开，见下一条）。
    metadata = {"thread_id": THREAD, "unattended": True, "unattended_profile": "read-only"}
    with patch.object(permission_manager, "request_approval_outcome", fail):
        result = await confirm_before_run("knowledge", UPDATE, "call-1", metadata, {})
    assert "无人值守" in result.blocked_message and "只读档" in result.blocked_message


@pytest.mark.asyncio
@pytest.mark.parametrize("profile", [UNATTENDED_PROFILE_WORKSPACE_WRITE, UNATTENDED_PROFILE_FULL])
async def test_unattended_update_writes_by_profile_through_tool_node(profile: str) -> None:
    """无人值守（定时 / 任务节点 / IM 渠道都带这组 metadata）按档自动写，不弹卡、不等人。"""
    fake = FakeStorage()
    metadata = {"thread_id": THREAD, "chat_mode": "agent", "unattended": True, "unattended_profile": profile}
    config = {"metadata": metadata, "configurable": {"thread_id": THREAD}}
    calls = [
        {"name": "knowledge", "id": "r", "args": {"action": "read", "object_uuid": DOC_UUID}},
        {"name": "knowledge", "id": "u", "args": UPDATE},
    ]

    async def no_card(**_kwargs):
        raise AssertionError("无人值守不该弹卡等人")

    results = []
    async with _fake_backend(fake):
        with patch("app.agent.services.tool_permissions.dispatch", no_card):
            for call in calls:
                results += await execute_partitioned(
                    partition_tool_calls([call]), {"knowledge": knowledge}, asyncio.Semaphore(1), config
                )
    outputs = [trace["output"] for _message, trace in results]
    assert json.loads(outputs[1])["updated"]["object_uuid"] == DOC_UUID, outputs[1]
