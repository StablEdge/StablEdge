"""``issue create`` 的参数预检与宿主请求体（从 ``issue_tool`` 拆出，① 维护，同事三线接口 §1）。

``assignee=colleague`` 不经这里：它不进待接受，由 :mod:`issue_dispatch_card` 出派待办确认卡。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from app.tools.issue_constants import ACTION_CREATE, ASSIGNEE_EXISTING_THREAD, REVIEWER_AGENT

if TYPE_CHECKING:
    from app.tools.issue_tool import _IssueInput


def create_payload(args: _IssueInput) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "action": ACTION_CREATE,
        "title": args.title.strip(),
        "description": args.description,
        "acceptance": args.acceptance,
        "assignee": args.assignee,
    }
    optional = {
        "priority": args.priority,
        "due_at": args.due_at,
        "reviewer": args.reviewer,
        "assignee_thread_id": args.assignee_thread_id.strip() if args.assignee == ASSIGNEE_EXISTING_THREAD else None,
        "reviewer_thread_id": args.reviewer_thread_id.strip() if args.reviewer == REVIEWER_AGENT else None,
        "sync_to": args.sync_to.strip() or None,
    }
    payload.update({key: value for key, value in optional.items() if value is not None})
    return payload


def precheck_create(args: _IssueInput) -> str:
    if not args.title.strip():
        return "Error: create 需要 title。"
    if args.assignee == ASSIGNEE_EXISTING_THREAD and not args.assignee_thread_id.strip():
        return "Error: assignee=existingThread 时需要 assignee_thread_id。"
    if args.reviewer == REVIEWER_AGENT and not args.reviewer_thread_id.strip():
        return "Error: reviewer=agent 时需要 reviewer_thread_id。"
    return ""
