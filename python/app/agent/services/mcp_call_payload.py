"""``/secure/mcp/call`` 请求体的组装（宿主 ``src-tauri/src/mcp/gateway_types.rs`` 的 ``CallRequest``）。

形状由跨进程契约测试守着：样本在 ``src-tauri/tests/fixtures/mcp_call_request_samples.json``，Python 侧
（``test_mcp_call_contract.py``）断言这里组出的请求体与样本一致，Rust 侧断言样本都能反序列化成 ``CallRequest``。

- ``unattended``：宿主是 ``Option<Unattended { mode, allowlist }>``。有人值守时**不带这个键**；
  无人值守时 ``mode`` 是任务节点的权限档（``read-only`` / ``workspace-write`` / ``full``，与宿主
  ``UNATTENDED_*`` 常量同值），``allowlist`` 是任务白名单里的 MCP 条目，宿主据此独立再判一次；
- ``unattended_profile`` / ``allowlist_match`` 只是 sidecar 自报，宿主只记审计（判定只看 ``unattended``）；
- ``approval``：审批后重试才带 ``{approval_id, decision, note}``。
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from typing import Any

from app.agent.services.unattended_policy import (
    META_UNATTENDED_ALLOWED_TOOLS,
    META_UNATTENDED_PROFILE,
    resolve_unattended_profile,
)
from app.issues_gate.gate_thread import with_gate_thread
from app.mcp.allowlist import mcp_allowlist_entries
from app.mcp.approval_choice import McpDecision
from app.mcp.constants import (
    CALL_ALLOWLIST_MATCH_KEY,
    CALL_APPROVAL_KEY,
    CALL_UNATTENDED_KEY,
    CALL_UNATTENDED_PROFILE_KEY,
    UNATTENDED_ALLOWLIST_KEY,
    UNATTENDED_MODE_KEY,
)


def new_request_id() -> str:
    return uuid.uuid4().hex


def unattended_block(metadata: Mapping[str, Any]) -> dict[str, Any]:
    """宿主 ``Unattended``：档位非法或缺省时按最小权限 ``read-only``（与 sidecar 守门同口径）。"""
    allowed = metadata.get(META_UNATTENDED_ALLOWED_TOOLS)
    return {
        UNATTENDED_MODE_KEY: resolve_unattended_profile(metadata.get(META_UNATTENDED_PROFILE)),
        UNATTENDED_ALLOWLIST_KEY: mcp_allowlist_entries(allowed if isinstance(allowed, list | tuple) else None),
    }


def call_payload(
    *,
    tool_name: str,
    arguments: dict[str, Any],
    thread_id: str,
    turn_id: str,
    call_id: str,
    metadata: Mapping[str, Any],
    unattended: bool,
    allow_match: str,
) -> dict[str, Any]:
    """第一次调用的请求体；``gate_thread_id`` 由 :func:`with_gate_thread` 补上。"""
    payload: dict[str, Any] = {
        "name": tool_name,
        "arguments": arguments,
        "thread_id": thread_id,
        "turn_id": turn_id,
        "call_id": call_id,
        "request_id": new_request_id(),
    }
    with_gate_thread(payload)
    if unattended:
        block = unattended_block(metadata)
        payload[CALL_UNATTENDED_KEY] = block
        # 自报档位与 mode 同值：sidecar 守门用的也是归一后的档位，宿主不会因此告警。
        payload[CALL_UNATTENDED_PROFILE_KEY] = block[UNATTENDED_MODE_KEY]
        payload[CALL_ALLOWLIST_MATCH_KEY] = allow_match
    return payload


def recheck_payload(payload: Mapping[str, Any]) -> dict[str, Any]:
    """等待中的卡被唤醒后的复查：同一次调用（``call_id`` 不变），``request_id`` 换新，不带审批。"""
    return {**payload, "request_id": new_request_id()}


def retry_payload(payload: Mapping[str, Any], approval_id: str, decision: McpDecision) -> dict[str, Any]:
    """用户在确认卡上做出选择后的重试：``call_id`` 不变、``request_id`` 换新，带宿主 ``ApprovalDecision``。"""
    return {
        **payload,
        "request_id": new_request_id(),
        CALL_APPROVAL_KEY: {"approval_id": approval_id, "decision": decision.decision, "note": decision.note},
    }
