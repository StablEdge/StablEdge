"""Memory mutation approval contracts inside the trusted Sidecar boundary."""

from __future__ import annotations

import hashlib
import json
import time
from collections.abc import Mapping
from dataclasses import asdict, dataclass
from typing import Any, Literal, cast

from app.agent.services.tool_protocol import canonical_tool_identity
from app.logging_redaction import redact_sensitive
from app.tools.memory_constants import MEMORY_BY_ID_ACTIONS

APPROVAL_SCOPE_SINGLE_CALL = "single_call"
MEMORY_APPROVAL_METADATA_KEY = "memory_approval_attestation"
MEMORY_APPROVAL_POLICY_VERSION = 2
MEMORY_APPROVAL_SUMMARY_CHARS = 160
MEMORY_APPROVAL_SESSION_KEY = "memory_write"
MEMORY_APPROVAL_MAX_AGE_MS = 5 * 60 * 1000

MemoryDecisionSource = Literal["user", "unattended:full"]


@dataclass(frozen=True, slots=True)
class MemoryApprovalAttestation:
    receipt_id: str
    decision_source: MemoryDecisionSource
    action: str
    parent_thread_id: str
    tool_call_id: str
    params_sha256: str
    issued_at_ms: int
    policy_version: int = MEMORY_APPROVAL_POLICY_VERSION

    def to_dict(self) -> dict[str, str | int]:
        return asdict(self)


def memory_params_sha256(tool_name: str, tool_input: Mapping[str, Any] | None) -> str:
    canonical_name, action = canonical_tool_identity(tool_name, tool_input)
    args = tool_input or {}
    # 按编号的动作：scope 只是核对用（工具层已校验与条目一致），不发给宿主；Rust 侧按空串计入哈希。
    scope = "" if action in MEMORY_BY_ID_ACTIONS else str(args.get("scope") or "")
    payload = {
        "tool": canonical_name,
        "action": action,
        "scope": scope,
        "memory_id": str(args.get("memory_id") or ""),
        "expected_revision": int(args.get("expected_revision") or 0),
        "kind": str(args.get("kind") or ""),
        "title": str(args.get("title") or ""),
        "text": str(args.get("note") or args.get("text") or ""),
        "tags": list(args.get("tags") or []),
    }
    encoded = json.dumps(
        payload,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def validate_memory_attestation(
    value: object,
    *,
    tool_name: str,
    tool_input: Mapping[str, Any],
    parent_thread_id: str,
) -> MemoryApprovalAttestation | None:
    if not isinstance(value, Mapping):
        return None
    try:
        decision_source = str(value["decision_source"])
        if decision_source not in {"user", "unattended:full"}:
            return None
        attestation = MemoryApprovalAttestation(
            receipt_id=str(value["receipt_id"]),
            decision_source=cast(MemoryDecisionSource, decision_source),
            action=str(value["action"]),
            parent_thread_id=str(value["parent_thread_id"]),
            tool_call_id=str(value["tool_call_id"]),
            params_sha256=str(value["params_sha256"]),
            issued_at_ms=int(value["issued_at_ms"]),
            policy_version=int(value["policy_version"]),
        )
    except (KeyError, TypeError, ValueError):
        return None
    _, action = canonical_tool_identity(tool_name, tool_input)
    now_ms = int(time.time() * 1000)
    if (
        attestation.decision_source not in {"user", "unattended:full"}
        or attestation.policy_version != MEMORY_APPROVAL_POLICY_VERSION
        or attestation.action != action
        or attestation.parent_thread_id != parent_thread_id
        or not attestation.receipt_id
        or not attestation.tool_call_id
        or attestation.params_sha256 != memory_params_sha256(tool_name, tool_input)
        or attestation.issued_at_ms > now_ms
        or now_ms - attestation.issued_at_ms > MEMORY_APPROVAL_MAX_AGE_MS
    ):
        return None
    return attestation


def build_memory_attestation(
    *,
    approval_id: str,
    decision_source: MemoryDecisionSource,
    tool_name: str,
    tool_input: Mapping[str, Any],
    parent_thread_id: str,
    tool_call_id: str,
) -> MemoryApprovalAttestation:
    _, action = canonical_tool_identity(tool_name, tool_input)
    return MemoryApprovalAttestation(
        receipt_id=approval_id,
        decision_source=decision_source,
        action=action,
        parent_thread_id=parent_thread_id,
        tool_call_id=tool_call_id,
        params_sha256=memory_params_sha256(tool_name, tool_input),
        issued_at_ms=int(time.time() * 1000),
    )


def memory_approval_display(tool_name: str, tool_input: Mapping[str, Any]) -> dict[str, Any]:
    """Return a bounded display payload; never forward the full memory text."""
    _, action = canonical_tool_identity(tool_name, tool_input)
    text = str(tool_input.get("note") or tool_input.get("text") or "")
    redacted = redact_sensitive(text)
    summary = redacted[:MEMORY_APPROVAL_SUMMARY_CHARS]
    return {
        "action": action,
        "action_name": {
            "append": "新增长期记忆",
            "update": "修正长期记忆",
            "forget": "软删除长期记忆",
        }.get(action, "修改长期记忆"),
        "scope": str(tool_input.get("scope") or ""),
        "memory_id": str(tool_input.get("memory_id") or ""),
        "kind": str(tool_input.get("kind") or ""),
        "title": redact_sensitive(str(tool_input.get("title") or "")),
        "tags": list(tool_input.get("tags") or []),
        "text_chars": len(text),
        "summary": summary,
        "summary_truncated": len(redacted) > len(summary),
    }
