"""``issue`` 工具三个只读列表（``list_inbox`` / ``list_doing`` / ``list_review``）的渲染：纯函数，不发请求。

宿主回包（``/secure/issue/inbox``）里标题、同事名、外部来源名已经包好不可信边界，这里原样列出、
不再加工，并带上宿主给的边界说明（``untrusted_note``）、截断提示（``note``）与降级说明（``degraded``）。
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
from typing import Any

from app.tools.issue_inbox_constants import ACTION_LIST_DOING, ACTION_LIST_INBOX, ITEM_WOULD_ACCEPT

#: ``PendingItem.source`` → 给模型看的来源说明（接口 §5）。
SOURCE_LABELS: dict[str, str] = {
    "colleague_task": "同事派来的任务",
    "colleague_request": "同事请你的 Agent 做事",
    "colleague_share": "同事转发、加入待办",
    "external": "外部来源",
    "agent_proposal": "Agent 提议的待办",
    "declined_back": "我派给同事、被拒绝后回到我手上",
}
#: ``exec_preview.reason`` → 接受后执行方式的依据（宿主 ``ExecDefaultReason``）。
EXEC_REASON_LABELS: dict[str, str] = {
    "vertical_superior": "派发人是上级",
    "allowlisted": "派发人在派发白名单里",
    "not_allowlisted": "派发人不在派发白名单里",
    "allowlist_lapsed": "派发白名单已到期",
    "external_source": "外部来源",
    "relation_unknown": "派发关系未知",
}
#: ``review_via`` → 批准走哪一路。
REVIEW_VIA_LABELS: dict[str, str] = {
    "colleague": "同事交回",
    "thread": "对话里的 Agent 已提交",
}
#: ``degraded`` → 说明。
DEGRADED_LABELS: dict[str, str] = {
    "colleague_tasks_unavailable": "注意：这次没读到同事派来的任务（未登录团队账号或网络问题），列表里可能缺这一类。",
    "colleague_tasks_partial": "注意：同事派来的任务太多，只读了一部分，更早的可能没列出。",
}
STATE_AUTO_ACCEPTED = "auto_accepted"
#: ``IssueBrief.assignee.kind``（宿主 ``BriefAssigneeKind``）。
ASSIGNEE_KIND_SELF = "self"
ASSIGNEE_KIND_THREAD = "thread"
TIME_FORMAT = "%Y-%m-%d %H:%M"
FIELD_SEPARATOR = "｜"

EMPTY_TEXT: dict[str, str] = {
    ACTION_LIST_INBOX: "没有等你接的任务。",
    ACTION_LIST_DOING: "没有正在做的任务。",
}
EMPTY_REVIEW_TEXT = "没有等你验收的任务。"
HEADINGS: dict[str, str] = {
    ACTION_LIST_INBOX: "等我接的（共 {total} 条；用 accept / decline 时传方括号里的 item_key）：",
    ACTION_LIST_DOING: "我在做的（共 {total} 条）：",
}
REVIEW_HEADING = "等我验收的（共 {total} 条；用 approve / return 时传方括号里的 issue_id）："


def _time(ms: Any) -> str:
    if not isinstance(ms, int) or isinstance(ms, bool) or ms <= 0:
        return ""
    return datetime.fromtimestamp(ms / 1000).astimezone().strftime(TIME_FORMAT)


def _join(parts: list[str]) -> str:
    return FIELD_SEPARATOR.join(part for part in parts if part)


def _who(person: Any) -> str:
    return str(person.get("display") or "") if isinstance(person, Mapping) else ""


def exec_line(preview: Any) -> str:
    """接受后的执行方式（只读，宿主现算；Agent 改不了）。"""
    if not isinstance(preview, Mapping):
        return ""
    reason = EXEC_REASON_LABELS.get(str(preview.get("reason") or ""), "")
    mode = "接受后静默执行（命令、联网不再逐条确认）" if preview.get("silent") else "接受后命令需逐条确认"
    return f"{mode}，依据：{reason}" if reason else mode


def _inbox_line(item: Mapping[str, Any]) -> str:
    source = SOURCE_LABELS.get(str(item.get("source") or ""), str(item.get("source") or ""))
    who = _who(item.get("from"))
    parts = [
        f"- [{item.get('key')}] {item.get('title')}",
        f"{source}{'：' + who if who else ''}",
        f"来于 {_time(item.get('createdAt'))}" if _time(item.get("createdAt")) else "",
        f"截止 {_time(item.get('dueAt'))}" if _time(item.get("dueAt")) else "",
    ]
    if item.get("state") == STATE_AUTO_ACCEPTED:
        parts.append(f"已按待接受规则自动接收（任务 {item.get('issueId')}），不用再处理")
    else:
        parts.append("自动模式下会接收（仍要本人决定）" if item.get(ITEM_WOULD_ACCEPT) else "")
        parts.append(exec_line(item.get("exec_preview")))
    return _join(parts)


def _assignee(person: Any) -> str:
    if not isinstance(person, Mapping):
        return ""
    kind = person.get("kind")
    if kind == ASSIGNEE_KIND_SELF:
        return "本人"
    display = str(person.get("display") or "")
    if kind == ASSIGNEE_KIND_THREAD:
        label = "本对话" if person.get("current_thread") else "对话"
        return f"{label} {display}".rstrip()
    return f"同事 {display}".rstrip()


def _brief_line(issue: Mapping[str, Any], review: bool) -> str:
    parts = [f"- [{issue.get('issue_id')}] {issue.get('title')}", f"状态：{issue.get('status')}"]
    if review:
        via = REVIEW_VIA_LABELS.get(str(issue.get("review_via") or ""), "")
        submitted = _time(issue.get("submitted_at"))
        parts += [f"{via}：{_assignee(issue.get('submitted_by'))}", f"交回于 {submitted}" if submitted else ""]
    else:
        parts.append(f"负责：{_assignee(issue.get('assignee'))}")
    due = _time(issue.get("due_at"))
    parts.append(f"截止 {due}" if due else "")
    return _join(parts)


def _footer(data: Mapping[str, Any]) -> list[str]:
    lines = [str(data.get("note") or "").strip()]
    lines.append(DEGRADED_LABELS.get(str(data.get("degraded") or ""), ""))
    lines.append(str(data.get("untrusted_note") or "").strip())
    return [line for line in lines if line]


def render_list(action: str, data: Mapping[str, Any]) -> str:
    """三个列表的纯文本；空列表也带上降级说明（读不到同事任务时不能说「没有」就完事）。"""
    if action == ACTION_LIST_INBOX:
        rows = [item for item in data.get("items") or [] if isinstance(item, Mapping)]
        lines = [_inbox_line(item) for item in rows]
    else:
        rows = [item for item in data.get("issues") or [] if isinstance(item, Mapping)]
        lines = [_brief_line(item, action != ACTION_LIST_DOING) for item in rows]
    if not rows:
        empty = EMPTY_TEXT.get(action, EMPTY_REVIEW_TEXT)
        return "\n".join([empty] + [DEGRADED_LABELS.get(str(data.get("degraded") or ""), "")]).strip()
    heading = HEADINGS.get(action, REVIEW_HEADING).format(total=data.get("total", len(rows)))
    return "\n".join([heading, *lines, *_footer(data)])
