"""head 的 interrupt 键：上一轮为什么、在哪一步没有正常结束（方案 §5.5）。

记录由宿主在那一轮结束时写下，只在历史仍以那一轮结尾时随下一次请求下发一次；
这里只负责把它写成一行。例如：
``user_stop · 执行 terminal 时（已启动，结果未返回） · 已输出的部分回复保留在历史里``
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

SEPARATOR = " · "
TOOL_JOINER = ", "

_REASON_NOTES: dict[str, str] = {
    "user_stop": "",
    "user_insert": "the user inserted this message while the previous turn was in progress",
    "quota_exhausted": "quota used up",
    "upstream_error": "",
    "network": "connection to the model service dropped",
    "timeout": "request timed out",
    "step_limit": "reached the per-turn step limit",
    "internal_error": "",
    "app_exit": "the app exited or was aborted during this turn",
    "task_timeout": "the workflow node hit its time limit and the task runtime stopped this turn",
    "task_cancel": "the workflow run was cancelled, so this node's turn was stopped",
}


def _stage_text(record: Mapping[str, Any]) -> str:
    stage = record.get("stage") or ""
    if stage == "tool":
        tools = TOOL_JOINER.join(str(tool) for tool in record.get("tools") or []) or "a tool"
        if record.get("approval_requested"):
            return f"while running {tools} (user approval was requested; neither the approval nor the result came back)"
        return f"while running {tools} (started; no result came back)"
    if stage == "generating":
        return "while generating the reply"
    return "before the reply started"


def _reason_note(reason: str, record: Mapping[str, Any]) -> str:
    retries = int(record.get("retries") or 0)
    retried = f", retried {retries} times" if retries else ""
    if reason == "upstream_error":
        status = record.get("upstream_status")
        return (f"provider returned {status}" if status else "provider returned an error") + retried
    if reason == "internal_error":
        detail = " ".join(str(record.get("detail") or "").split())
        return f"internal error: {detail}" if detail else "internal error"
    note = _REASON_NOTES.get(reason, "")
    return note + retried if note and reason == "timeout" else note


def interrupt_value(record: Mapping[str, Any] | None) -> str | None:
    """记录写成 head 值；没有记录返回 None（本轮不适用）。"""
    if not record or not record.get("reason"):
        return None
    reason = str(record["reason"])
    parts = [reason, _stage_text(record)]
    note = _reason_note(reason, record)
    if note:
        parts.append(note)
    if record.get("partial_output") and reason != "user_insert":
        parts.append("the partial reply already output is kept in history")
    prior = int(record.get("prior_interrupts") or 0)
    if prior:
        parts.append(f"interrupted {prior} times in a row before this")
    return SEPARATOR.join(parts)
