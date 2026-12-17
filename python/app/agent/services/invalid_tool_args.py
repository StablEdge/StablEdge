"""把"参数不是合法 JSON"的调用变成该工具的错误结果，而不是让本轮报错结束。

流式收尾时 `tool_call_guard` 把结构完整、却解析失败的调用挂在 AIMessage 的
``additional_kwargs[INVALID_TOOL_ARGS_KWARG]`` 上。这类失败是确定性的，原样重发与分块
纠偏都没用；以前它会让本轮报错结束，坏调用却已推给前端、落进会话记录且没有结果，
下一轮模型以为没执行，再发一遍——跨轮次死循环（2026-10-26 Internal 实测）。

这里分两步：agent 节点收到回复后，保证这些调用都留在 ``tool_calls`` 里（LangChain
可能把它们放进 ``invalid_tool_calls``，图会以为没有工具要执行而直接结束），参数清空；
工具节点执行前把它们拦下，回执里带上真实的解析错误和参数结尾，让模型在本轮就换写法。
"""

from __future__ import annotations

import logging
from typing import Any

from app.agent.services.invalid_tool_args_examples import invalid_args_hint
from app.llm.proxy.tool_call_guard import INVALID_TOOL_ARGS_KWARG
from app.primitives.messages import BaseMessage, ToolMessage

logger = logging.getLogger(__name__)

INVALID_TOOL_ARGS_MESSAGE = (
    "Error: 工具 {name} 的参数不是合法 JSON（{error}），这次调用没有执行。\n"
    "参数结尾：{tail}\n"
    "这不是输出过长导致的截断，原样重发会得到同样的结果。\n"
    "{hint}"
)
_TOOL_CALL_TYPE = "tool_call"


def invalid_tool_args(message: BaseMessage | None) -> dict[str, dict[str, Any]]:
    """取出消息上登记的参数不合法调用，按 tool_call id 索引；没有 id 的无法配对，忽略。"""
    extra = getattr(message, "additional_kwargs", None) or {}
    entries = extra.get(INVALID_TOOL_ARGS_KWARG) or []
    return {str(entry["id"]): entry for entry in entries if isinstance(entry, dict) and entry.get("id")}


def restore_invalid_tool_calls(resp: Any) -> None:
    """让参数不合法的调用以空参数留在 ``resp.tool_calls`` 里，图才会进入工具节点给出错误结果。"""
    invalid = invalid_tool_args(resp)
    if not invalid:
        return
    tool_calls = [dict(call) for call in (getattr(resp, "tool_calls", None) or [])]
    present = {str(call.get("id") or "") for call in tool_calls}
    for call in tool_calls:
        if str(call.get("id") or "") in invalid:
            call["args"] = {}
    leftovers = []
    for call in getattr(resp, "invalid_tool_calls", None) or []:
        call_id = str(call.get("id") or "")
        if call_id in invalid and call_id not in present:
            tool_calls.append({"name": call.get("name") or "", "args": {}, "id": call_id, "type": _TOOL_CALL_TYPE})
            present.add(call_id)
        elif call_id not in invalid:
            leftovers.append(call)
    for call_id, entry in invalid.items():
        if call_id not in present:
            tool_calls.append({"name": entry.get("name") or "", "args": {}, "id": call_id, "type": _TOOL_CALL_TYPE})
    resp.tool_calls = tool_calls
    if hasattr(resp, "invalid_tool_calls"):
        resp.invalid_tool_calls = leftovers
    logger.warning("Restored %d tool call(s) with invalid arguments as error results", len(invalid))


def reject_invalid_tool_args(
    calls: list[dict[str, Any]],
    invalid: dict[str, dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[tuple[ToolMessage, dict[str, Any]]]]:
    """返回 (照常执行的调用, 因参数不合法被拦下的调用及其结果)。"""
    if not invalid:
        return calls, []
    allowed: list[dict[str, Any]] = []
    rejected: list[tuple[ToolMessage, dict[str, Any]]] = []
    for call in calls:
        call_id = str(call.get("id") or "")
        entry = invalid.get(call_id)
        if entry is None:
            allowed.append(call)
            continue
        tool_name = str(call.get("name") or entry.get("name") or "")
        content = INVALID_TOOL_ARGS_MESSAGE.format(
            name=tool_name,
            error=entry.get("error") or "",
            tail=entry.get("tail") or "",
            hint=invalid_args_hint(tool_name),
        )
        rejected.append(
            (
                ToolMessage(content=content, tool_call_id=call_id),
                {
                    "tool_call_id": call_id,
                    "tool_name": tool_name,
                    "tool_input": {},
                    "output": content,
                    "success": False,
                    # 不记 TOOL_ARGUMENTS_INVALID：重复失败守卫按 (工具名, 参数) 比对，
                    # 这里的参数被清空成 {}，记上会误拦之后合法的空参数调用。
                    "duration_ms": 0,
                },
            )
        )
    return allowed, rejected


__all__ = [
    "INVALID_TOOL_ARGS_MESSAGE",
    "invalid_tool_args",
    "reject_invalid_tool_args",
    "restore_invalid_tool_calls",
]
