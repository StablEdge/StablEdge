"""memory 工具长期记忆（user / project）各 action 的执行体。

网关代理由调用方（``MemoryTool._arun``）传入：工具在全部前置检查（范围、对话上下文、编号核对、审批回执）
通过后才创建代理，检查失败的调用不会碰宿主。会话级记忆走 ``thread_memory``。
"""

from __future__ import annotations

import json
import logging

from app.logging_redaction import redact_credentials
from app.security_proxy import RustSecurityProxy
from app.tools.memory_constants import (
    MEMORY_APPEND_EMPTY_MESSAGE,
    MEMORY_EMPTY_MESSAGE,
    MEMORY_INVALID_SCOPE_MESSAGE,
    MEMORY_LONG_TERM_SCOPES,
)
from app.tools.memory_error_constants import (
    MEMORY_CONFLICT_PREVIEW_CHARS,
    MEMORY_DUPLICATE_MESSAGE,
    MEMORY_FORGOTTEN_MESSAGE,
    MEMORY_NOT_FOUND_MESSAGE,
    MEMORY_RESULT_FIELD_DUPLICATE,
    MEMORY_RESULT_FIELD_DUPLICATE_OF,
    MEMORY_RESULT_FIELD_SIMILAR_TO,
    MEMORY_RESULT_FIELD_UNCHANGED,
    MEMORY_SIMILAR_HINT,
    MEMORY_UNCHANGED_MESSAGE,
)
from app.tools.public_errors import (
    MEMORY_DOMAIN,
    conflict_revision,
    is_expected_rejection,
    memory_write_error,
    public_tool_error,
)

logger = logging.getLogger(__name__)

Attestation = dict[str, str | int]


def invalid_scope_message(scope: object) -> str:
    return MEMORY_INVALID_SCOPE_MESSAGE.format(scope=scope)


def _dumps(value: object) -> str:
    return json.dumps(value, ensure_ascii=False)


async def memory_read(proxy: RustSecurityProxy, scope: str, thread_id: str) -> str:
    """Read one scope: every deep memory plus the experience catalog (titles only)."""
    if scope not in MEMORY_LONG_TERM_SCOPES:
        return invalid_scope_message(scope)
    try:
        data = await proxy.memory_read(scope, thread_id)
        if not data.get("deep") and not data.get("experience_total"):
            return MEMORY_EMPTY_MESSAGE
        return _dumps(data)
    except Exception as e:
        if is_expected_rejection(str(e)):
            # 宿主的确定性拒绝（如全局对话没有项目记忆）是正常结果，回执已告诉模型怎么改。
            logger.warning("memory read rejected: %s", e)
        else:
            logger.exception("memory read failed")
        return public_tool_error(MEMORY_DOMAIN, e)


async def memory_append(
    proxy: RustSecurityProxy,
    scope: str,
    note: str,
    thread_id: str,
    tags: list[str] | None = None,
    attestation: Attestation | None = None,
    *,
    kind: str | None = None,
    title: str | None = None,
) -> str:
    """Append one deep or experience memory; the Rust host enforces length and budget."""
    if scope not in MEMORY_LONG_TERM_SCOPES:
        return invalid_scope_message(scope)
    if not note or not note.strip():
        return MEMORY_APPEND_EMPTY_MESSAGE
    try:
        result = await proxy.memory_append(scope, note, thread_id, tags, attestation, kind=kind, title=title)
    except Exception as e:
        logger.exception("memory append failed")
        return public_tool_error(MEMORY_DOMAIN, e)
    return append_receipt(scope, result)


def append_receipt(scope: str, result: dict) -> str:
    """append 回执：完全相同未写入时说明已有哪条；相近照写时附提示与 ``similar_to``（Q-286）。"""
    entry = result.get("entry")
    if result.get(MEMORY_RESULT_FIELD_DUPLICATE):
        existing = str(result.get(MEMORY_RESULT_FIELD_DUPLICATE_OF) or (entry or {}).get("id") or "")
        head = MEMORY_DUPLICATE_MESSAGE.format(id=existing, revision=result.get("revision"))
        fields = {MEMORY_RESULT_FIELD_DUPLICATE: True, MEMORY_RESULT_FIELD_DUPLICATE_OF: existing, "entry": entry}
        return f"{head}\n{_dumps(fields)}"
    detail = f" {_dumps(entry)}" if entry else ""
    receipt = f"Memory saved to {scope} scope.{detail}".rstrip()
    similar = result.get(MEMORY_RESULT_FIELD_SIMILAR_TO)
    if isinstance(similar, dict) and similar.get("id"):
        hint = MEMORY_SIMILAR_HINT.format(id=similar["id"])
        receipt += f"\n{hint}\n{_dumps({MEMORY_RESULT_FIELD_SIMILAR_TO: similar})}"
    return receipt


async def memory_search(
    proxy: RustSecurityProxy,
    scope: str,
    query: str,
    thread_id: str,
    limit: int = 10,
    tags: list[str] | None = None,
    kind: str | None = None,
) -> str:
    """Search structured memory in user or current-project scope."""
    if scope not in MEMORY_LONG_TERM_SCOPES:
        return invalid_scope_message(scope)
    try:
        return _dumps(await proxy.memory_search(scope, query, thread_id, limit, tags, kind))
    except Exception as e:
        logger.exception("memory search failed")
        return public_tool_error(MEMORY_DOMAIN, e)


async def memory_get(proxy: RustSecurityProxy, memory_id: str, thread_id: str) -> str:
    """Read one visible memory entry by its stable id."""
    try:
        entry = await proxy.memory_get(memory_id, thread_id)
        return _dumps(entry) if entry else MEMORY_NOT_FOUND_MESSAGE
    except Exception as e:
        logger.exception("memory get failed")
        return public_tool_error(MEMORY_DOMAIN, e)


async def memory_update(
    proxy: RustSecurityProxy,
    memory_id: str,
    text: str,
    thread_id: str,
    expected_revision: int,
    tags: list[str] | None = None,
    attestation: Attestation | None = None,
    *,
    kind: str | None = None,
    title: str | None = None,
) -> str:
    """Update one visible memory entry; a stale revision fails with the current one attached."""
    try:
        entry = await proxy.memory_update(
            memory_id, text, thread_id, expected_revision, tags, attestation, kind=kind, title=title
        )
    except Exception as e:
        logger.exception("memory update failed")
        preview = await _conflict_preview(proxy, e, memory_id, thread_id)
        return memory_write_error(e, memory_id, expected_revision, preview)
    if not entry:
        return MEMORY_NOT_FOUND_MESSAGE
    if entry.get(MEMORY_RESULT_FIELD_UNCHANGED):
        return f"{MEMORY_UNCHANGED_MESSAGE.format(revision=entry.get('revision'))}\n{_dumps(entry)}"
    return _dumps(entry)


async def _conflict_preview(proxy: RustSecurityProxy, error: Exception, memory_id: str, thread_id: str) -> str:
    """修订号冲突时读一次现状，给模型看当前内容的开头（脱敏、截短）；不是冲突或读不到时为空。"""
    if conflict_revision(error) is None:
        return ""
    try:
        current = await proxy.memory_get(memory_id, thread_id)
    except Exception as read_error:  # noqa: BLE001 -- 摘要只是附加信息
        logger.warning("memory conflict preview unavailable: %s", read_error)
        return ""
    text = " ".join(str((current or {}).get("text") or "").split())
    return redact_credentials(text)[:MEMORY_CONFLICT_PREVIEW_CHARS]


async def memory_forget(
    proxy: RustSecurityProxy,
    memory_id: str,
    thread_id: str,
    expected_revision: int,
    attestation: Attestation | None = None,
) -> str:
    """Forget one visible memory entry; a stale revision fails with the current one attached."""
    try:
        result = await proxy.memory_forget(memory_id, thread_id, expected_revision, attestation)
        if not result.get("success"):
            return MEMORY_NOT_FOUND_MESSAGE
        # 宿主回填被删条目的范围与种类，卡片据此显示档位；旧宿主没有时只回固定句。
        entry = result.get("entry")
        detail = f" {_dumps(entry)}" if entry else ""
        return MEMORY_FORGOTTEN_MESSAGE + detail
    except Exception as e:
        logger.exception("memory forget failed")
        preview = await _conflict_preview(proxy, e, memory_id, thread_id)
        return memory_write_error(e, memory_id, expected_revision, preview)
