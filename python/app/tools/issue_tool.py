"""``issue``：Agent 查看与推进派给自己会话的任务（宿主 ``issues.db``）。

「自己」由宿主按本轮作用域沿归属链（工作树作用域 → 子代理 → 父对话）解析，模型填不了
别的会话。工具只能读任务、上报进展、留言、提问、提交验收和（作为验收人时）验收；
删除任务、改验收人、改授权档位都不在这里，peer 消息或外部文本经 Agent 转述也扩大不了授权。

``create``（Q98）新建的待办只进「待接受」，本人接受后才进任务板；参数与前端手动新建对齐，
负责人 / 验收人只是建议。没有档位字段。``assignee=colleague`` 不进待接受，出派待办确认卡（:mod:`issue_dispatch_card`）。
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.config import config
from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool, StructuredTool
from app.runtime.context import fs_scope_thread_id
from app.security_proxy.compat import loopback_client
from app.tools.issue_constants import (
    ACTION_ASK,
    ACTION_CREATE,
    ACTION_LIST_MINE,
    ACTION_NOTE,
    ACTION_REPORT_STATUS,
    ACTION_REVIEW,
    ACTION_SUBMIT,
    ACTIONS_NEEDING_ID,
    ASSIGNEE_COLLEAGUE,
    DEFAULT_ASSIGNEE,
    ISSUE_HISTORY_FIELD,
    ISSUE_HISTORY_HEADING,
    ISSUE_HISTORY_MAX_ENTRIES,
    ISSUE_HISTORY_NOTE,
    ISSUE_LIST_DESCRIPTION_CHARS,
    ISSUE_REQUEST_TIMEOUT_SECONDS,
    ISSUE_ROUTE,
    ISSUE_TOOL_NAME,
    PRIORITY_MAX,
    PRIORITY_MIN,
    SYNC_TO_BUILTIN,
    SYNC_TO_SEPARATOR,
)
from app.tools.issue_create_args import create_payload, precheck_create
from app.tools.issue_dispatch_card import ColleagueRef, run_dispatch
from app.tools.issue_ext_decide import run_decide_external
from app.tools.issue_ext_decide_constants import (
    ACTION_DECIDE_EXTERNAL,
    DECIDE_EXTERNAL_DESCRIPTION,
    DECIDE_REASON_MAX_CHARS,
)
from app.tools.issue_inbox_actions import run_inbox
from app.tools.issue_inbox_constants import (
    ACTION_LOOKUP_PERSON,
    EXTERNAL_PLATFORM_RULES,
    INBOX_ACTIONS,
    INBOX_DESCRIPTION,
    LIST_LIMIT_MAX,
    LIST_LIMIT_MIN,
    PERSON_LOOKUP_DESCRIPTION,
    PERSON_QUERY_MAX_CHARS,
)
from app.tools.issue_person import run_lookup_person

logger = logging.getLogger(__name__)

_DESCRIPTION = (
    (
        "Tasks assigned to this chat (created by the user in the task inbox). Use it to read task requirements and acceptance criteria, report progress, ask questions and submit for acceptance; "
        "when you are the designated reviewer, give the acceptance verdict with review. "
        "action: list_mine lists your open tasks; get reads one (issue_id); "
        "report_status reports progress (issue_id, status=running|idle|blocked|failed, optional text); "
        "note records a progress note (issue_id, text); ask asks the user a question that must be answered before you can continue (issue_id, question); "
        "submit submits for acceptance when done (issue_id, summary of what you did and how to verify it); "
        "review reviews someone else's submission (issue_id, accept, reason; reason is required when rejecting). "
        "create proposes a new todo (title, optional description, acceptance, priority 0-3, due_at, assignee, reviewer); "
        "only create one when the user explicitly asked for it or a follow-up genuinely needs to be split out. "
        "It goes to the user's intake inbox, not straight onto the task board: the user accepts or rejects it. "
        "assignee=newThread (default) | existingThread (with assignee_thread_id, a chat in the same project) | self; "
        "which chat it goes to is only a suggestion, the user decides when accepting. "
        "assignee=colleague (with colleagues, 1-10, one copy each) asks a colleague to do it: it skips the inbox and shows "
        "the user a dispatch card instead; nothing is sent until the user confirms there, so never claim it was sent. "
        "sync_to (optional, create only) picks where the todo is synced: 'builtin' keeps it local and never sends it out; "
        "'<platform>:<target>' syncs it to a platform the user has already connected in settings "
        "(only the connected platform and its currently bound repository or space are accepted; "
        "anything else is rejected by the host). "
        "Once the user accepts it, it is published publicly under the user's own identity and token. "
        "If omitted, it follows the parent task (the open task assigned to this chat), otherwise builtin. "
        "The intake card shows where it will be synced and the user can change it before accepting. "
        "Rejected todos come back in the create result and in list_mine; do not create them again. "
        "Limits: you cannot delete tasks or change the reviewer or authorization level; operations above your level such as pushing, opening PRs or merging are stopped by the host and passed to the user for approval. "
    )
    + INBOX_DESCRIPTION
    + " "
    + PERSON_LOOKUP_DESCRIPTION
    + DECIDE_EXTERNAL_DESCRIPTION
    + EXTERNAL_PLATFORM_RULES
)


class _IssueInput(BaseModel):
    action: Literal[
        "list_mine", "get", "report_status", "note", "ask", "submit", "review", "create",
        "list_inbox", "list_doing", "list_review", "accept", "decline", "approve", "return",
        "lookup_person", "decide_external",
    ]  # fmt: skip
    issue_id: str = Field(
        default="",
        description="Task id; required except for list_* / create / accept / decline / lookup_person "
        "(decide_external takes it or intake_id)",
    )
    intake_id: str = Field(default="", description="Intake id from list_inbox, for decide_external")
    decision: Literal["approve", "reject"] | None = Field(
        default=None,
        description=f"For decide_external: approve, or reject with reason (up to {DECIDE_REASON_MAX_CHARS} chars)",
    )
    source: str = Field(default="", description="Task source id for lookup_person (the platform to look people up on)")
    query: str = Field(
        default="", description=f"Name or part of a name for lookup_person (up to {PERSON_QUERY_MAX_CHARS} characters)"
    )
    item_key: str = Field(default="", description="Item key from list_inbox, for accept / decline")
    to_thread: Literal["this", "new", "self"] | None = Field(
        default=None, description="For accept: this chat works on it (default), a new chat, or the user personally"
    )
    comment: str = Field(default="", description="Optional comment for approve; sent to the colleague with the result")
    limit: int | None = Field(default=None, ge=LIST_LIMIT_MIN, le=LIST_LIMIT_MAX, description="Max list_* items")
    status: Literal["running", "idle", "blocked", "failed"] | None = Field(
        default=None, description="Progress for report_status"
    )
    text: str = Field(default="", description="Explanation for report_status, or the content of note")
    question: str = Field(default="", description="Question for ask")
    summary: str = Field(default="", description="Delivery notes for submit")
    accept: bool | None = Field(default=None, description="For review: true accepts, false rejects")
    reason: str = Field(default="", description="Reason for review (required when rejecting), decline or return")
    title: str = Field(default="", description="Todo title for create (required)")
    description: str = Field(default="", description="Todo description for create")
    acceptance: str = Field(default="", description="Acceptance criteria for create")
    priority: int | None = Field(
        default=None, ge=PRIORITY_MIN, le=PRIORITY_MAX, description="Priority for create, 0 (lowest) to 3"
    )
    due_at: int | None = Field(default=None, description="Due time for create, epoch milliseconds")
    assignee: Literal["newThread", "existingThread", "self", "colleague"] = Field(
        default=DEFAULT_ASSIGNEE, description="Suggested assignee for create; the user decides when accepting"
    )
    colleagues: list[ColleagueRef] | None = Field(
        default=None, description="Colleagues for create when assignee=colleague (name, plus user_uuid when mentioned)"
    )
    assignee_thread_id: str = Field(default="", description="Chat id for create when assignee=existingThread")
    reviewer: Literal["human", "agent"] | None = Field(
        default=None, description="Suggested reviewer for create: the user (default) or another chat's agent"
    )
    reviewer_thread_id: str = Field(default="", description="Reviewer chat id for create when reviewer=agent")
    sync_to: str = Field(
        default="",
        description=(
            f"Where create syncs the todo: '{SYNC_TO_BUILTIN}' (local only) or "
            f"'platform{SYNC_TO_SEPARATOR}target' for a connected platform and its bound repository or space. "
            "Published under the user's identity once accepted. Empty follows the parent task, else builtin."
        ),
    )


class IssueToolError(RuntimeError):
    pass


async def call_issue(thread_id: str, payload: Mapping[str, Any]) -> dict[str, Any]:
    """POST 到宿主 ``/secure/issue``；宿主拒绝时抛 :class:`IssueToolError`，文本是宿主的错误信息。"""
    body = {"thread_id": thread_id, **payload}
    async with loopback_client() as client:
        resp = await client.post(
            f"{config.rust_security_url.rstrip('/')}{ISSUE_ROUTE}",
            json=body,
            timeout=ISSUE_REQUEST_TIMEOUT_SECONDS,
        )
    if resp.is_error:
        raise IssueToolError(resp.text.strip() or f"HTTP {resp.status_code}")
    data = resp.json()
    return dict(data) if isinstance(data, dict) else {}


def _line(issue: Mapping[str, Any]) -> str:
    return f"- [{issue.get('id')}] {issue.get('title')}（状态：{issue.get('status')}）"


def _history(entries: Any) -> list[str]:
    """「任务历史」小节：正文由宿主截断并包好外部条目，这里原样列出，不再加工。"""
    rows = [item for item in (entries or []) if isinstance(item, Mapping)][:ISSUE_HISTORY_MAX_ENTRIES]
    if not rows:
        return []
    lines = [ISSUE_HISTORY_HEADING, ISSUE_HISTORY_NOTE]
    for row in rows:
        text = str(row.get("text") or "").strip()
        head = f"- [{row.get('kind')} · {row.get('actor')}]"
        lines.append(f"{head}\n{text}" if "\n" in text else f"{head} {text}".rstrip())
    return lines


def _detail(issue: Mapping[str, Any], history: Any = None) -> str:
    parts = [_line(issue).removeprefix("- ")]
    for label, key in (("描述", "description"), ("验收标准", "acceptance"), ("待回答的问题", "question")):
        value = str(issue.get(key) or "").strip()
        if value:
            parts.append(f"{label}：{value}")
    return "\n".join(parts + _history(history))


def _rejected(items: Any) -> list[str]:
    """本对话新建过、被本人拒绝的待办；提醒模型不要重复新建。"""
    rows = [item for item in (items or []) if isinstance(item, Mapping)]
    if not rows:
        return []
    lines = ["用户拒绝过的待办（不要重复新建）："]
    for row in rows:
        reason = str(row.get("reason") or "").strip()
        suffix = f"（原因：{reason}）" if reason else ""
        lines.append(f"- {row.get('title')}{suffix}")
    return lines


def _render_created(data: Mapping[str, Any]) -> str:
    todo = data.get("todo")
    if not isinstance(todo, Mapping):
        return "宿主没有返回新建结果。"
    lines = [f"已新建待办 [{todo.get('intake_id')}]，在待接受里等用户决定（接受后才会派发）。"]
    return "\n".join(lines + _rejected(todo.get("rejected")))


def _render(action: str, data: Mapping[str, Any]) -> str:
    if action == ACTION_CREATE:
        return _render_created(data)
    if action == ACTION_LIST_MINE:
        issues = list(data.get("issues") or [])
        lines = [] if issues else ["当前没有派给你的未结束任务。"]
        for issue in issues:
            description = str(issue.get("description") or "")[:ISSUE_LIST_DESCRIPTION_CHARS]
            lines.append(f"{_line(issue)} {description}".rstrip())
        return "\n".join(lines + _rejected(data.get("rejected_todos")))
    issue = data.get("issue")
    if not isinstance(issue, Mapping):
        return "宿主没有返回任务。"
    return _detail(issue, data.get(ISSUE_HISTORY_FIELD))


def _payload(args: _IssueInput) -> dict[str, Any]:
    if args.action == ACTION_CREATE:
        return create_payload(args)
    payload: dict[str, Any] = {"action": args.action}
    if args.action != ACTION_LIST_MINE:
        payload["issue_id"] = args.issue_id.strip()
    if args.action == ACTION_REPORT_STATUS:
        payload.update(status=args.status, text=args.text)
    elif args.action == ACTION_NOTE:
        payload["text"] = args.text
    elif args.action == ACTION_ASK:
        payload["question"] = args.question
    elif args.action == ACTION_SUBMIT:
        payload["summary"] = args.summary
    elif args.action == ACTION_REVIEW:
        payload.update(accept=args.accept, reason=args.reason)
    return payload


def _precheck(args: _IssueInput) -> str:
    """本地能判断的缺参直接回给模型，不打宿主。"""
    if args.action in ACTIONS_NEEDING_ID and not args.issue_id.strip():
        return "Error: 需要 issue_id，先用 list_mine 查。"
    if args.action == ACTION_REPORT_STATUS and args.status is None:
        return "Error: report_status 需要 status（running / idle / blocked / failed）。"
    if args.action == ACTION_NOTE and not args.text.strip():
        return "Error: note 需要 text。"
    if args.action == ACTION_ASK and not args.question.strip():
        return "Error: ask 需要 question。"
    if args.action == ACTION_REVIEW and args.accept is None:
        return "Error: review 需要 accept。"
    if args.action == ACTION_REVIEW and args.accept is False and not args.reason.strip():
        return "Error: 打回时 reason 必填。"
    if args.action == ACTION_CREATE:
        return precheck_create(args)
    return ""


async def _run(config: RunnableConfig = None, **fields: Any) -> str:  # type: ignore[assignment]
    """执行一次 ``issue`` 调用。

    参数见 :class:`_IssueInput`（``fields`` 是模型给的入参，没给的取模型默认值）；``config`` 由工具运行时
    注入，用来判断有没有在场用户能点确认卡。返回给模型的纯文本：任务列表、任务详情、新建回执或
    ``Error: ...``；「同事待办」七个动作（list_inbox / list_doing / list_review / accept / decline / approve /
    return）转给 :func:`issue_inbox_actions.run_inbox`，四个会动手的动作返回 JSON 回执；``lookup_person`` 转给
    :func:`issue_person.run_lookup_person`（按来源查人，最多 10 条，远端 / 无人值守 / 外部任务会话拒绝）；
    ``decide_external`` 转给 :func:`issue_ext_decide.run_decide_external`（同意 / 拒绝外部审批：出确认卡，
    或安全确认关着 / 无人值守时由宿主按真值表无确认执行）。
    ``sync_to``（只用于 create，Q307）：``builtin``（内置、不外发）或 ``平台:仓库 / 空间``，只能选本人已连接
    的平台及其当前绑定的目标；本人接受后会以本人身份公开发出；不传时跟随父任务（本对话负责的未结束任务），
    再没有为内置。合法性只由宿主校验，不合法时原样返回宿主的 ``ISSUE_SYNC_ROUTE_INVALID``。
    边界：没有当前会话（非对话上下文）时直接拒绝；宿主拒绝时（含 create 限速、对话不存在或不在同一项目）
    原样返回宿主的错误码与信息。
    """
    args = _IssueInput(**fields)
    thread_id = fs_scope_thread_id() or ""
    if not thread_id:
        return "Error: issue 只在对话里可用。"
    if args.action in INBOX_ACTIONS:
        return await run_inbox(thread_id, args.action, args.model_dump(), config)
    if args.action == ACTION_LOOKUP_PERSON:
        return await run_lookup_person(thread_id, args.model_dump(), config)
    if args.action == ACTION_DECIDE_EXTERNAL:
        return await run_decide_external(thread_id, args.action, args.model_dump(), config)
    if args.action == ACTION_CREATE and args.assignee == ASSIGNEE_COLLEAGUE:
        return await run_dispatch(thread_id, args.model_dump(), config)
    problem = _precheck(args)
    if problem:
        return problem
    try:
        data = await call_issue(thread_id, _payload(args))
    except IssueToolError as error:
        return f"Error: {error}"
    except Exception as error:
        logger.warning("issue %s failed: %s", args.action, type(error).__name__)
        return "Error: 任务服务暂时不可用。"
    return _render(args.action, data)


def create_issue_tool() -> BaseTool:
    return StructuredTool.from_function(
        coroutine=_run,
        name=ISSUE_TOOL_NAME,
        description=_DESCRIPTION,
        args_schema=_IssueInput,
    )


ALL_ISSUE_TOOLS: list[BaseTool] = [create_issue_tool()]
