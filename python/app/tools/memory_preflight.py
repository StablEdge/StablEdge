"""memory 工具按编号操作（get / update / forget）的前置核对。

- ``scope`` 可缺省；传了就与条目实际所属范围比对，不一致报 ``MEMORY_SCOPE_MISMATCH``，不静默忽略。
- update / forget 缺 ``expected_revision`` 时不改任何东西，报 ``MEMORY_REVISION_REQUIRED`` 并附当前修订号。

修订号冲突（宿主返回 ``MEMORY_REVISION_CONFLICT``）的回执见 ``public_errors.memory_write_error``。
审批确认前（``memory_tools.prepare_memory_approval``）与工具执行时（``MemoryTool._arun``）共用同一核对，
注定失败的长期记忆写入不会先弹确认卡。
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any

from app.agent.services.memory_write_protocol import is_thread_memory_call
from app.security_proxy import RustSecurityProxy
from app.tools.memory_constants import (
    MEMORY_BY_ID_ACTIONS,
    MEMORY_INVALID_SCOPE_MESSAGE,
    MEMORY_REVISIONED_ACTIONS,
    MEMORY_SCOPES,
)
from app.tools.memory_error_constants import (
    MEMORY_ERROR_FIELD_CURRENT_REVISION,
    MEMORY_ERROR_FIELD_ENTRY_SCOPE,
    MEMORY_ERROR_FIELD_MEMORY_ID,
    MEMORY_ERROR_FIELD_SCOPE,
    MEMORY_NOT_FOUND_MESSAGE,
    MEMORY_REVISION_REQUIRED_MESSAGE,
    MEMORY_SCOPE_MISMATCH_MESSAGE,
)
from app.tools.public_errors import (
    MEMORY_DOMAIN,
    MEMORY_REVISION_REQUIRED,
    MEMORY_SCOPE_MISMATCH,
    public_tool_error,
    structured_tool_error,
)
from app.tools.thread_memory import find_thread_memory

ProxyFactory = Callable[[], RustSecurityProxy]


async def _lookup(action: str, args: Mapping[str, Any], thread_id: str, proxy: ProxyFactory) -> dict[str, Any] | None:
    memory_id = str(args.get("memory_id") or "")
    if is_thread_memory_call(action, args):
        return await find_thread_memory(thread_id, memory_id)
    entry = await proxy().memory_get(memory_id, thread_id)
    return dict(entry) if isinstance(entry, Mapping) else None


def _int(value: object) -> int:
    try:
        return int(str(value))
    except ValueError:
        return 0


def _scope_mismatch(action: str, memory_id: str, entry_scope: str, scope: str, current_revision: int) -> str:
    message = MEMORY_SCOPE_MISMATCH_MESSAGE.format(entry_scope=entry_scope, scope=scope)
    fields: dict[str, str | int] = {
        MEMORY_ERROR_FIELD_MEMORY_ID: memory_id,
        MEMORY_ERROR_FIELD_ENTRY_SCOPE: entry_scope,
        MEMORY_ERROR_FIELD_SCOPE: scope,
    }
    if action in MEMORY_REVISIONED_ACTIONS:
        fields[MEMORY_ERROR_FIELD_CURRENT_REVISION] = current_revision
    return structured_tool_error(MEMORY_SCOPE_MISMATCH, message, fields)


def _revision_required(action: str, memory_id: str, entry_scope: str, current_revision: int) -> str:
    message = MEMORY_REVISION_REQUIRED_MESSAGE.format(action=action, current_revision=current_revision)
    fields: dict[str, str | int] = {
        MEMORY_ERROR_FIELD_MEMORY_ID: memory_id,
        MEMORY_ERROR_FIELD_ENTRY_SCOPE: entry_scope,
        MEMORY_ERROR_FIELD_CURRENT_REVISION: current_revision,
    }
    return structured_tool_error(MEMORY_REVISION_REQUIRED, message, fields)


async def memory_preflight(action: str, args: Mapping[str, Any], thread_id: str, proxy: ProxyFactory) -> str | None:
    """按编号操作前的核对；返回错误回执，放行时返回 ``None``。

    ``proxy`` 是长期记忆网关的工厂（由调用方传入，便于与工具本体共用同一处替身）；会话级条目
    走 ``thread_memory``。不传 ``scope`` 且（对 update / forget）带了修订号时不访问宿主，保持原有行为。
    """
    if action not in MEMORY_BY_ID_ACTIONS:
        return None
    scope = args.get("scope")
    missing_revision = action in MEMORY_REVISIONED_ACTIONS and args.get("expected_revision") is None
    if scope is None and not missing_revision:
        return None
    if scope is not None and scope not in MEMORY_SCOPES:
        return MEMORY_INVALID_SCOPE_MESSAGE.format(scope=scope)
    try:
        entry = await _lookup(action, args, thread_id, proxy)
    except Exception as error:
        return public_tool_error(MEMORY_DOMAIN, error)
    if entry is None:
        return MEMORY_NOT_FOUND_MESSAGE
    memory_id = str(entry.get("id") or args.get("memory_id") or "")
    entry_scope = str(entry.get("scope") or "")
    current_revision = _int(entry.get("revision"))
    if scope is not None and scope != entry_scope:
        return _scope_mismatch(action, memory_id, entry_scope, str(scope), current_revision)
    if missing_revision:
        return _revision_required(action, memory_id, entry_scope, current_revision)
    return None
