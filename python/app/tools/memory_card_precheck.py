"""长期记忆确认卡弹出前的查重与合卡键（Q-286）。

- append：调宿主 ``/secure/memory/duplicate``。与已有条目**完全相同**就不弹卡，直接给模型成功回执
  （``duplicate: true``）；**相近**照常弹卡，卡片带 ``similar_to``，由用户判断。没命中时用宿主返回的
  ``norm_hash`` 与工作区做合卡键。宿主连不上时 user 范围退回原文哈希，project 范围不合卡（不知道工作区）。
- update / forget：参数完全相同才合卡，键在本地算。

合卡键放在卡片私有字段 ``MEMORY_GROUP_CARD_FIELD``，确认门下发卡片前取走（`memory_proposal_groups`）。
规范化与判重规则只在宿主实现一份（`recall/memory_dedup.rs`）。
"""

from __future__ import annotations

import hashlib
import json
import logging
from typing import Any

from app.security_proxy import RustSecurityProxy
from app.tools.memory_constants import (
    MEMORY_ACTION_APPEND,
    MEMORY_ACTION_FORGET,
    MEMORY_ACTION_UPDATE,
    MEMORY_GROUP_CARD_FIELD,
    MEMORY_KIND_EXPERIENCE,
    MEMORY_SCOPE_USER,
)
from app.tools.memory_error_constants import (
    MEMORY_DUPLICATE_MESSAGE,
    MEMORY_MATCH_EXACT,
    MEMORY_RESULT_FIELD_DUPLICATE,
    MEMORY_RESULT_FIELD_DUPLICATE_OF,
    MEMORY_RESULT_FIELD_SIMILAR_TO,
)

logger = logging.getLogger(__name__)

#: 宿主连不上时退回的原文哈希前缀，与宿主 ``norm_hash`` 不会相撞。
RAW_CONTENT_KEY_PREFIX = "raw:"
#: 卡片字段：查重读不到时标记，前端在额度那一行显示「暂时读不到」。
CARD_FIELD_CONTEXT_UNAVAILABLE = "context_unavailable"


def _sha256(material: str) -> str:
    return hashlib.sha256(material.encode()).hexdigest()


def _note(tool_input: dict[str, Any]) -> str:
    return str(tool_input.get("text") or tool_input.get("note") or "")


def _group(action: str, scope: str, workspace_uuid: str, kind: str, content_key: str) -> dict[str, Any]:
    key = {"action": action, "scope": scope, "workspace_uuid": workspace_uuid, "kind": kind, "content_key": content_key}
    return {MEMORY_GROUP_CARD_FIELD: key}


def duplicate_receipt(found: dict[str, Any]) -> str:
    """弹卡前查到完全相同的条目：给模型的成功回执（不是错误）。"""
    existing = str(found.get("id") or "")
    head = MEMORY_DUPLICATE_MESSAGE.format(id=existing, revision=found.get("revision"))
    fields = {
        MEMORY_RESULT_FIELD_DUPLICATE: True,
        MEMORY_RESULT_FIELD_DUPLICATE_OF: existing,
        "revision": found.get("revision"),
        "match": MEMORY_MATCH_EXACT,
    }
    return f"{head}\n{json.dumps(fields, ensure_ascii=False)}"


async def memory_card_precheck(
    proxy: RustSecurityProxy, tool_input: dict[str, Any], thread_id: str
) -> tuple[dict[str, Any], str]:
    """返回 ``(并进卡片的字段, 给模型的回执)``；回执非空表示不弹卡。"""
    action = str(tool_input.get("action") or "")
    if action in {MEMORY_ACTION_UPDATE, MEMORY_ACTION_FORGET}:
        params = [
            action,
            str(tool_input.get("memory_id") or ""),
            tool_input.get("expected_revision"),
            _note(tool_input).strip(),
            tool_input.get("kind"),
            tool_input.get("title"),
            sorted(str(tag) for tag in tool_input.get("tags") or []),
        ]
        return _group(action, "", "", "", _sha256(json.dumps(params, ensure_ascii=False))), ""
    if action != MEMORY_ACTION_APPEND:
        return {}, ""
    scope = str(tool_input.get("scope") or "")
    kind = str(tool_input.get("kind") or MEMORY_KIND_EXPERIENCE)
    text = _note(tool_input)
    try:
        result = await proxy.memory_duplicate(
            scope, thread_id, text, kind=tool_input.get("kind"), title=tool_input.get("title")
        )
    except Exception as error:  # noqa: BLE001 -- 查重失败照常弹卡，只是不合卡、不提示相近
        logger.warning("memory duplicate check unavailable: %s", error)
        if scope != MEMORY_SCOPE_USER:
            return {CARD_FIELD_CONTEXT_UNAVAILABLE: True}, ""
        raw_key = RAW_CONTENT_KEY_PREFIX + _sha256(f"{kind}\n{text.strip()}")
        return {**_group(action, scope, "", kind, raw_key), CARD_FIELD_CONTEXT_UNAVAILABLE: True}, ""
    found = result.get("duplicate")
    if isinstance(found, dict) and found.get("match") == MEMORY_MATCH_EXACT:
        return {}, duplicate_receipt(found)
    extra = _group(action, scope, str(result.get("workspace_uuid") or ""), kind, str(result.get("norm_hash") or ""))
    if isinstance(found, dict):
        extra[MEMORY_RESULT_FIELD_SIMILAR_TO] = found
    return extra, ""
