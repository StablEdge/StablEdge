"""流式收尾时被补过值的工具调用：执行结果里告诉模型哪些字段被按空字符串处理了。

上游偶尔把空字符串参数丢掉（``"new_text": }``），``tool_args_repair`` 在流式累加时补成 ``""``，
调用才能执行。以前只记日志、模型不知道：它要是本来想传非空值（比如参数在别处被截掉），就会以为写对了。
现在 ``tool_call_guard`` 把被补值的字段名挂在 AIMessage 的 ``additional_kwargs[REPAIRED_TOOL_ARGS_KWARG]``
上，这里把它标到对应调用上，执行时写进工具 run metadata；ToolMessage 与两条事件流（主流程
``stream_routes``、子代理 ``delegate_stream``）都经 ``with_call_notices`` 加同一句提示，回放逐字一致。
提示只写字段名，不写值。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.services.wrapped_arguments import with_unwrapped_notice
from app.agent.skill_identity import needs_verbatim_skill_result
from app.llm.proxy.tool_call_guard import REPAIRED_TOOL_ARGS_KWARG

__all__ = [
    "ARGUMENTS_REPAIRED_FIELDS_KEY",
    "ARGUMENTS_REPAIRED_NOTICE",
    "mark_repaired_calls",
    "repaired_fields",
    "with_call_notices",
]

#: 归一后的调用与工具运行 metadata 上记被补值的字段名列表（没有时为空列表）。
ARGUMENTS_REPAIRED_FIELDS_KEY = "arguments_repaired_fields"
ARGUMENTS_REPAIRED_NOTICE = (
    "[参数已自动修复] 字段 {fields} 的值在传输中缺失，已按空字符串执行；如果本意不是传空值，请补上该字段的值重新调用。"
)
_FIELD_SEPARATOR = "、"


def _repaired_by_id(message: Any) -> dict[str, list[str]]:
    extra = getattr(message, "additional_kwargs", None) or {}
    entries = extra.get(REPAIRED_TOOL_ARGS_KWARG) or []
    found: dict[str, list[str]] = {}
    for entry in entries:
        if isinstance(entry, Mapping) and entry.get("id") and isinstance(entry.get("fields"), list):
            found[str(entry["id"])] = [str(name) for name in entry["fields"] if name]
    return found


def mark_repaired_calls(calls: list[dict[str, Any]], source_message: Any) -> list[dict[str, Any]]:
    """把发出这批调用的 AIMessage 上登记的被补值字段标到对应调用上；没有登记时原样返回。"""
    repaired = _repaired_by_id(source_message)
    if not repaired:
        return calls
    marked: list[dict[str, Any]] = []
    for call in calls:
        fields = repaired.get(str(call.get("id") or ""))
        marked.append({**call, ARGUMENTS_REPAIRED_FIELDS_KEY: fields} if fields else call)
    return marked


def repaired_fields(tool_call: Mapping[str, Any]) -> list[str]:
    """调用上标记的被补值字段（写进工具 run metadata 用）；子代理继承父级 metadata，所以没有时也写空列表。"""
    fields = tool_call.get(ARGUMENTS_REPAIRED_FIELDS_KEY)
    return [str(name) for name in fields] if isinstance(fields, list) else []


def with_call_notices(
    text: str, metadata: Mapping[str, Any] | None, tool_name: str = "", tool_args: object = None
) -> str:
    """工具成功输出前加参数改写提示：先「参数已展开」，再「参数已自动修复」。三处出口共用，逐字一致。

    要原样透传的 Skill 结果（Q279，按 *tool_name* / *tool_args* 与正文判断）两种提示都不加，原样返回。
    """
    if needs_verbatim_skill_result(tool_name, tool_args, text):
        return text
    text = with_unwrapped_notice(text, metadata)
    fields = (metadata or {}).get(ARGUMENTS_REPAIRED_FIELDS_KEY)
    if not isinstance(fields, list) or not fields:
        return text
    notice = ARGUMENTS_REPAIRED_NOTICE.format(fields=_FIELD_SEPARATOR.join(str(name) for name in fields))
    return f"{notice}\n{text}"
