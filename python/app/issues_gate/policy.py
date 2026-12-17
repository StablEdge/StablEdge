"""间接执行守门的两层：工具列表层不暴露、调用层再判一次。

两层都只按宿主 issues gate 的判定执行（调用层见 :mod:`app.issues_gate.client`，列表层与执行封顶合并成一次
批量询问，见 :mod:`app.issues_gate.tool_filter`）；会话用 :func:`app.runtime.context.fs_scope_thread_id`，
与文件 / 终端网关同一来源。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, TypeVar

from app.agent.services.tool_protocol import canonical_tool_identity, deferred_target
from app.issues_gate import client
from app.issues_gate.constants import ACTION_SCOPED_ACTIONS, ARG_SCOPED_ACTIONS, WHOLE_TOOL_ACTIONS
from app.issues_gate.tool_filter import filter_gated_tools
from app.runtime.context import fs_scope_thread_id
from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME

T = TypeVar("T")


def action_for_call(tool_name: str, tool_input: Any) -> str | None:
    """这次调用属于哪类间接执行；不属于返回 ``None``。延迟调用与旧工具名按真实工具身份判。"""
    args = tool_input if isinstance(tool_input, Mapping) else {}
    name, action = canonical_tool_identity(tool_name, args)
    args = _real_args(tool_name, args)
    found = WHOLE_TOOL_ACTIONS.get(name) or ACTION_SCOPED_ACTIONS.get((name, action))
    if found is not None:
        return found
    scoped = ARG_SCOPED_ACTIONS.get((name, action))
    if scoped is not None and str(args.get(scoped[0]) or "").strip():
        return scoped[1]
    return None


def _real_args(tool_name: str, args: Mapping[str, Any]) -> Mapping[str, Any]:
    """延迟调用的真实参数；其他调用原样返回。"""
    target = deferred_target(args) if tool_name == CALL_DEFERRED_TOOL_NAME else None
    return target[1] if target is not None else args


async def filter_indirect_tools(tools: Sequence[T]) -> list[T]:
    """只过间接执行这一道：去掉本会话被宿主拒绝的整工具类间接执行工具；问不到同样去掉。

    拼工具列表时两道一起过用 :func:`app.issues_gate.tool_filter.filter_gated_tools`（只问宿主一次）。
    """
    return await filter_gated_tools(tools, cap=False)


async def indirect_exec_block(tool_name: str, tool_input: Any) -> str | None:
    """调用层守门：属于间接执行且宿主不放行时返回拒绝文本。"""
    action = action_for_call(tool_name, tool_input)
    if action is None:
        return None
    return await client.check(fs_scope_thread_id(), action)
