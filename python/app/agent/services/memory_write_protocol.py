"""memory 工具写入的分档判定：长期记忆写入逐次审批，会话级记忆（scope thread）的写入不审批。

工具分流（``MemoryTool._arun``）与审批 / 无人值守判定共用 ``is_thread_memory_call``，
保证免审批的调用只可能写到会话级记忆，碰不到长期记忆。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.services.tool_protocol import (
    MEMORY_TOOL,
    MEMORY_WRITE_ACTIONS,
    canonical_tool_identity,
    deferred_target,
)
from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME
from app.tools.memory_constants import MEMORY_BY_ID_ACTIONS, MEMORY_SCOPE_THREAD, THREAD_MEMORY_ID_PREFIX


def is_thread_memory_call(action: str, args: Mapping[str, Any] | None) -> bool:
    """memory 调用是否落在会话级记忆。

    按编号定位的动作只看编号前缀（传入的 scope 由 ``memory_preflight`` 核对，不参与分流）；其余看 scope。
    """
    args = args or {}
    if action in MEMORY_BY_ID_ACTIONS:
        return str(args.get("memory_id") or "").startswith(THREAD_MEMORY_ID_PREFIX)
    return args.get("scope") == MEMORY_SCOPE_THREAD


def _memory_args(tool_name: str, tool_input: Mapping[str, Any] | None) -> Mapping[str, Any] | None:
    if tool_name == CALL_DEFERRED_TOOL_NAME and (target := deferred_target(tool_input)) is not None:
        return target[1]
    return tool_input


def _is_write(tool_name: str, tool_input: Mapping[str, Any] | None) -> tuple[bool, str]:
    canonical_name, canonical_action = canonical_tool_identity(tool_name, tool_input)
    return canonical_name == MEMORY_TOOL and canonical_action in MEMORY_WRITE_ACTIONS, canonical_action


def is_thread_memory_write(tool_name: str, tool_input: Mapping[str, Any] | None) -> bool:
    """会话级记忆的写入：只影响当前对话，不走长期记忆的逐次审批。"""
    write, action = _is_write(tool_name, tool_input)
    return write and is_thread_memory_call(action, _memory_args(tool_name, tool_input))


def is_memory_write(tool_name: str, tool_input: Mapping[str, Any] | None) -> bool:
    """长期记忆写入（需要逐次审批）；会话级记忆的写入不算。"""
    write, action = _is_write(tool_name, tool_input)
    return write and not is_thread_memory_call(action, _memory_args(tool_name, tool_input))
