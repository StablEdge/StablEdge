"""会话级记忆（scope ``thread``）：memory 工具的分支实现与每轮动态区块的取值。

只作用于当前对话，宿主按 thread_id 隔离；写入不走长期记忆的审批回执。条目在每轮动态
部分（Definition head 的 ``thread_memory``）原样列出，压缩不改写，system 前段不变。
"""

from __future__ import annotations

import json
import logging
from typing import Any

from app.config import config
from app.recall.generated_memory_contract import THREAD_MEMORY_MAX_ENTRIES, THREAD_MEMORY_MAX_TOTAL_CHARS
from app.security_proxy import RustSecurityProxy
from app.tools.memory_constants import (
    MEMORY_APPEND_EMPTY_MESSAGE,
    MEMORY_EMPTY_MESSAGE,
    MEMORY_REVISIONED_ACTIONS,
    MEMORY_SCOPE_THREAD,
    THREAD_MEMORY_HEADING,
    THREAD_MEMORY_LINE,
)
from app.tools.memory_error_constants import (
    MEMORY_CANDIDATE_FIELD_ID,
    MEMORY_CANDIDATE_FIELD_PREVIEW,
    MEMORY_CANDIDATE_FIELD_REVISION,
    MEMORY_ERROR_FIELD_CANDIDATES,
    MEMORY_ERROR_FIELD_CHARS,
    MEMORY_ERROR_FIELD_ENTRIES,
    MEMORY_ERROR_FIELD_MAX_CHARS,
    MEMORY_ERROR_FIELD_MAX_ENTRIES,
    MEMORY_FORGOTTEN_MESSAGE,
    MEMORY_NOT_FOUND_MESSAGE,
    THREAD_BUDGET_CANDIDATES_MAX,
    THREAD_BUDGET_CODE,
    THREAD_BUDGET_HINT,
    THREAD_BUDGET_PREVIEW_CHARS,
)
from app.tools.public_errors import memory_write_error, public_tool_error

logger = logging.getLogger(__name__)

_NOT_FOUND_MESSAGE = MEMORY_NOT_FOUND_MESSAGE


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)


def _one_line(text: object) -> str:
    return " ".join(str(text or "").split())


def format_thread_memory(entries: list[dict[str, Any]]) -> str:
    """动态区块正文：标题带用量，每条一行；没有条目时返回空串（不出区块）。"""
    lines = [
        THREAD_MEMORY_LINE.format(id=entry.get("id"), revision=entry.get("revision"), text=_one_line(entry.get("text")))
        for entry in entries
    ]
    if not lines:
        return ""
    chars = sum(len(str(entry.get("text") or "")) for entry in entries)
    return "\n".join([THREAD_MEMORY_HEADING.format(entries=len(lines), chars=chars), *lines])


async def load_thread_memory(thread_id: str, proxy: RustSecurityProxy | None = None) -> str | None:
    """本轮注入的会话级记忆；读失败返回 None（本轮不更新该区块，不清空模型已见的值）。"""
    try:
        return format_thread_memory(await (proxy or _proxy()).thread_memory_list(thread_id))
    except Exception as e:
        logger.warning("thread memory load failed: %s", e)
        return None


async def _read(thread_id: str, query: str | None = None) -> str:
    entries = await _proxy().thread_memory_list(thread_id)
    if query is not None:
        needle = query.strip().casefold()
        entries = [entry for entry in entries if needle in str(entry.get("text") or "").casefold()]
    return _dumps(entries) if entries else MEMORY_EMPTY_MESSAGE


async def find_thread_memory(thread_id: str, memory_id: str) -> dict[str, Any] | None:
    """按编号取本对话的一条记忆（含 scope 与 revision）；没有时返回 ``None``，读失败抛出。"""
    entries = await _proxy().thread_memory_list(thread_id)
    return next((item for item in entries if item.get("id") == memory_id), None)


async def _get(thread_id: str, memory_id: str) -> str:
    entry = await find_thread_memory(thread_id, memory_id)
    return _dumps(entry) if entry else _NOT_FOUND_MESSAGE


async def _append(thread_id: str, text: str) -> str:
    if not text or not text.strip():
        return MEMORY_APPEND_EMPTY_MESSAGE
    result = await _proxy().thread_memory_append(thread_id, text)
    entry = result.get("entry")
    detail = f" {_dumps(entry)}" if entry else ""
    return f"Memory saved to {MEMORY_SCOPE_THREAD} scope.{detail}".rstrip()


async def _update(thread_id: str, memory_id: str, text: str, expected_revision: int) -> str:
    entry = await _proxy().thread_memory_update(thread_id, memory_id, text, expected_revision)
    return _dumps(entry) if entry else _NOT_FOUND_MESSAGE


async def _forget(thread_id: str, memory_id: str, expected_revision: int) -> str:
    result = await _proxy().thread_memory_forget(thread_id, memory_id, expected_revision)
    if not result.get("success"):
        return _NOT_FOUND_MESSAGE
    entry = result.get("entry")
    detail = f" {_dumps(entry)}" if entry else ""
    return MEMORY_FORGOTTEN_MESSAGE + detail


async def budget_error(thread_id: str, error: Exception) -> str:
    """超额的回执（#24）：公开错误首行不变，追加整理办法，再附一行 JSON：用量、上限与可整理的条目。

    候选按字数从长到短取前几条（带编号、修订号与开头几个字），模型拿来就能直接 forget / update。
    列表读不到时只回公开错误。
    """
    head = f"{public_tool_error('memory', error)}\n{THREAD_BUDGET_HINT}"
    try:
        entries = await _proxy().thread_memory_list(thread_id)
    except Exception as list_error:
        logger.warning("thread memory list after budget error failed: %s", type(list_error).__name__)
        return head
    ranked = sorted(entries, key=lambda entry: len(str(entry.get("text") or "")), reverse=True)
    candidates = [
        {
            MEMORY_CANDIDATE_FIELD_ID: entry.get("id"),
            MEMORY_CANDIDATE_FIELD_REVISION: entry.get("revision"),
            MEMORY_ERROR_FIELD_CHARS: len(str(entry.get("text") or "")),
            MEMORY_CANDIDATE_FIELD_PREVIEW: _one_line(entry.get("text"))[:THREAD_BUDGET_PREVIEW_CHARS],
        }
        for entry in ranked[:THREAD_BUDGET_CANDIDATES_MAX]
    ]
    detail = {
        MEMORY_ERROR_FIELD_ENTRIES: len(entries),
        MEMORY_ERROR_FIELD_CHARS: sum(len(str(entry.get("text") or "")) for entry in entries),
        MEMORY_ERROR_FIELD_MAX_ENTRIES: THREAD_MEMORY_MAX_ENTRIES,
        MEMORY_ERROR_FIELD_MAX_CHARS: THREAD_MEMORY_MAX_TOTAL_CHARS,
        MEMORY_ERROR_FIELD_CANDIDATES: candidates,
    }
    return f"{head}\n{_dumps({'error': {'code': THREAD_BUDGET_CODE, 'retryable': False, **detail}})}"


async def run_thread_memory(action: str, thread_id: str, kwargs: dict[str, Any]) -> str:
    """memory 工具落到会话级记忆的分支；kind / title / tags 不适用，传了也忽略。"""
    try:
        if action == "read":
            return await _read(thread_id)
        if action == "search":
            return await _read(thread_id, str(kwargs.get("query") or ""))
        if action == "get":
            return await _get(thread_id, kwargs["memory_id"])
        if action == "append":
            return await _append(thread_id, kwargs["text"])
        if action == "update":
            return await _update(thread_id, kwargs["memory_id"], kwargs["text"], kwargs["expected_revision"])
        if action == "forget":
            return await _forget(thread_id, kwargs["memory_id"], kwargs["expected_revision"])
    except Exception as e:
        logger.exception("thread memory %s failed", action)
        # 宿主经代理抛的是只带文本的 RuntimeError（已收敛成公开错误），没有结构化的码可取，只能按码文本匹配。
        if THREAD_BUDGET_CODE in str(e):
            return await budget_error(thread_id, e)
        if action in MEMORY_REVISIONED_ACTIONS:
            return memory_write_error(e, str(kwargs.get("memory_id") or ""), int(kwargs.get("expected_revision") or 0))
        return public_tool_error("memory", e)
    raise ValueError(f"Unsupported memory action: {action}")
