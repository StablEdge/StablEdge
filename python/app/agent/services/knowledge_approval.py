"""`knowledge` 写动作（update / rename / drive_mkdir / drive_upload / drive_replace / drive_favorite）的确认契约：展示载荷、单次审批证明与工具侧校验。

与 memory 写入同一条通路（接入方案 §4.3）：`tool_confirm` 弹单次确认卡并签发证明，
`tool_execution` 把证明注入工具 metadata，工具执行前按参数哈希核对。差别在于：
- 无人值守（含远端 / 手机端轮次）按档位签发：可写工作区与完全档自动通过，证明来源记
  ``unattended:<档位>``，工具侧还要核对本轮确实是这一档；只读档拒绝（11-23 用户定）。
- 展示载荷来自写前预览（读当前版本、比对 read 时的版本），注定失败的写不弹卡。
"""

from __future__ import annotations

import hashlib
import json
import time
from collections.abc import Mapping
from dataclasses import asdict, dataclass
from typing import Any

from app.agent.services.tool_protocol import canonical_tool_identity
from app.agent.services.unattended_policy import (
    KNOWLEDGE_WRITE_UNATTENDED_PROFILES,
    META_UNATTENDED_PROFILE,
    is_unattended_metadata,
)
from app.knowledge.constants import OBJECT_KIND_FOLDER
from app.knowledge.drive_constants import (
    ACTION_DRIVE_FAVORITE,
    ACTION_DRIVE_MKDIR,
    ACTION_DRIVE_REPLACE,
    ACTION_DRIVE_UPLOAD,
    DRIVE_CLOUD_WRITE_ACTIONS,
)
from app.logging_redaction import redact_sensitive

KNOWLEDGE_APPROVAL_METADATA_KEY = "knowledge_approval_attestation"
KNOWLEDGE_APPROVAL_SESSION_KEY = "knowledge_write"
KNOWLEDGE_APPROVAL_POLICY_VERSION = 1
KNOWLEDGE_APPROVAL_MAX_AGE_MS = 5 * 60 * 1000
KNOWLEDGE_DECISION_SOURCE_USER = "user"
#: 无人值守自动通过时的证明来源前缀，后接档位（同长期记忆的 ``unattended:full``）。
KNOWLEDGE_DECISION_SOURCE_UNATTENDED_PREFIX = "unattended:"
#: 确认卡标题；前端按 action 取 i18n 文案，这里只是缺省展示名。
KNOWLEDGE_ACTION_NAMES: dict[str, str] = {
    "update": "修改知识库文档",
    "rename": "重命名知识库文档",
    ACTION_DRIVE_MKDIR: "在云盘新建目录",
    ACTION_DRIVE_UPLOAD: "上传文件到云盘",
    ACTION_DRIVE_REPLACE: "替换云盘文件内容",
    ACTION_DRIVE_FAVORITE: "修改云盘收藏",
}
#: 云盘写动作参与审批哈希的额外字段；改任何一个，证明都会失效。
KNOWLEDGE_DRIVE_HASHED_FIELDS: tuple[str, ...] = ("parent_uuid", "path", "favorited")
#: rename 指向自建目录（知识库）时的标题；预览载荷的 `object_kind` 为 folder。
KNOWLEDGE_RENAME_FOLDER_NAME = "重命名知识库"
KNOWLEDGE_UNATTENDED_BLOCKED = (
    "Error: 无人值守运行在只读档不能修改或重命名知识库文档；需要可写工作区或完全档，或由用户在场确认。"
)
KNOWLEDGE_DRIVE_UNATTENDED_BLOCKED = (
    "Error: 无人值守运行在只读档不能写云盘（新建目录、上传、替换、收藏）；需要可写工作区或完全档，或由用户在场确认。"
)


@dataclass(frozen=True, slots=True)
class KnowledgeApprovalAttestation:
    receipt_id: str
    decision_source: str
    action: str
    parent_thread_id: str
    tool_call_id: str
    params_sha256: str
    issued_at_ms: int
    policy_version: int = KNOWLEDGE_APPROVAL_POLICY_VERSION

    def to_dict(self) -> dict[str, str | int]:
        return asdict(self)


def _drive_params(args: Mapping[str, Any]) -> dict[str, Any]:
    """云盘写动作多出来的参数：只在出现时进哈希，update / rename 的旧哈希值保持不变。"""
    extra: dict[str, Any] = {}
    for key in KNOWLEDGE_DRIVE_HASHED_FIELDS:
        value = args.get(key)
        if value is None:
            continue
        extra[key] = value if isinstance(value, bool) else str(value)
    return extra


def knowledge_params_sha256(tool_name: str, tool_input: Mapping[str, Any] | None) -> str:
    canonical_name, action = canonical_tool_identity(tool_name, tool_input)
    args = tool_input or {}
    payload = {
        "tool": canonical_name,
        "action": action,
        "object_uuid": str(args.get("object_uuid") or "").strip().lower(),
        "name": str(args.get("name") or ""),
        "content": str(args.get("content") or ""),
    }
    payload.update(_drive_params(args))
    encoded = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def build_knowledge_attestation(
    metadata: Mapping[str, Any] | None = None,
    *,
    approval_id: str,
    tool_name: str,
    tool_input: Mapping[str, Any],
    parent_thread_id: str,
    tool_call_id: str,
) -> KnowledgeApprovalAttestation:
    """来源按本轮 metadata 定；只读档无人值守本应在预览时被拦，万一走到这里签出的是核不过的空来源。"""
    _, action = canonical_tool_identity(tool_name, tool_input)
    return KnowledgeApprovalAttestation(
        receipt_id=approval_id,
        decision_source=knowledge_decision_source(metadata) or "",
        action=action,
        parent_thread_id=parent_thread_id,
        tool_call_id=tool_call_id,
        params_sha256=knowledge_params_sha256(tool_name, tool_input),
        issued_at_ms=int(time.time() * 1000),
    )


def knowledge_decision_source(metadata: Mapping[str, Any] | None) -> str | None:
    """这一轮能签发的证明来源：有人在场 ``user``；无人值守放开档 ``unattended:<档位>``；否则 None。"""
    md = dict(metadata or {})
    if not is_unattended_metadata(md):
        return KNOWLEDGE_DECISION_SOURCE_USER
    profile = md.get(META_UNATTENDED_PROFILE)
    if profile in KNOWLEDGE_WRITE_UNATTENDED_PROFILES:
        return f"{KNOWLEDGE_DECISION_SOURCE_UNATTENDED_PREFIX}{profile}"
    return None


def validate_knowledge_attestation(
    value: object,
    *,
    tool_name: str,
    tool_input: Mapping[str, Any],
    parent_thread_id: str,
    metadata: Mapping[str, Any] | None = None,
) -> KnowledgeApprovalAttestation | None:
    """核对证明；来源必须等于本轮能签发的那一种（有人在场只认 user，无人值守只认本档）。"""
    if not isinstance(value, Mapping):
        return None
    try:
        attestation = KnowledgeApprovalAttestation(
            receipt_id=str(value["receipt_id"]),
            decision_source=str(value["decision_source"]),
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
        attestation.decision_source != knowledge_decision_source(metadata)
        or attestation.policy_version != KNOWLEDGE_APPROVAL_POLICY_VERSION
        or attestation.action != action
        or attestation.parent_thread_id != parent_thread_id
        or not attestation.receipt_id
        or not attestation.tool_call_id
        or attestation.params_sha256 != knowledge_params_sha256(tool_name, tool_input)
        or attestation.issued_at_ms > now_ms
        or now_ms - attestation.issued_at_ms > KNOWLEDGE_APPROVAL_MAX_AGE_MS
    ):
        return None
    return attestation


def _redact_preview(preview: Mapping[str, Any]) -> dict[str, Any]:
    display = dict(preview)
    for key in ("name", "old_name", "new_name", "parent_name", "file_name", "local_path"):
        if key in display:
            display[key] = redact_sensitive(display[key])
    hunks = display.get("hunks")
    if isinstance(hunks, list):
        display["hunks"] = [
            {
                **hunk,
                "before": redact_sensitive(hunk.get("before", "")),
                "after": redact_sensitive(hunk.get("after", "")),
            }
            for hunk in hunks
            if isinstance(hunk, Mapping)
        ]
    return display


async def prepare_knowledge_approval(
    args: Mapping[str, Any],
    metadata: Mapping[str, Any],
    parent_thread_id: str,
) -> tuple[dict[str, Any] | None, str]:
    """确认卡展示载荷：``(载荷, "")``；不该弹卡时返回 ``(None, 给模型的回执)``。"""
    # 只读档无人值守不弹卡直接拒；放开档照样跑写前预览，卡由审批入口按档位自动裁决。
    if knowledge_decision_source(metadata) is None:
        drive = str(args.get("action") or "") in DRIVE_CLOUD_WRITE_ACTIONS
        return None, KNOWLEDGE_DRIVE_UNATTENDED_BLOCKED if drive else KNOWLEDGE_UNATTENDED_BLOCKED
    from app.knowledge.service import write_preview

    preview, error = await write_preview(args, parent_thread_id)
    if preview is None:
        return None, error
    action = str(preview.get("action") or "")
    title = KNOWLEDGE_ACTION_NAMES.get(action, "")
    if preview.get("object_kind") == OBJECT_KIND_FOLDER:
        title = KNOWLEDGE_RENAME_FOLDER_NAME
    return {**_redact_preview(preview), "action_name": title}, ""
