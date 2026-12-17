"""对话定时工具（S1）：`schedule_create` / `schedule_list` / `schedule_delete`。

- 登记前的定时确认卡在确认门（`tool_confirm_schedule`）：preview → 出卡 → 用户批准后把参数指纹与卡上
  最终去处 / 权限档写进 metadata；`schedule_create` 核对指纹后才调宿主，没有证明一律不登记。
- 对话身份由运行时填写（`schedule_gateway`），模型给不了、也改不了；只能列出 / 删除本对话的定时项。
- 注册受 `SCHEDULE_TOOLS_ENABLED` 开关控制（`registered_schedule_tools`），0.4.5 起默认开启。
- 开放范围（0.4.5 定）：只在 Agent Lite 与 Agent Complex 里提供；Chat 模式不提供定时（`filter_tools_by_mode`
  的 Chat 白名单里没有 `schedule_*`）。子代理也拿不到（工具面从 `_get_base_tools()` 收窄，定时只挂主图），
  无人值守轮由本体与确认门回 `SCHEDULE_UNATTENDED_FORBIDDEN`；锁定测试见 test_schedule_shared_rules.py。
"""

from __future__ import annotations

from typing import Any

from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool, tool
from app.tools.schedule_args import (
    ARG_PROFILE,
    ARG_PROMPT,
    ARG_TARGET,
    ARG_TIMEZONE,
    ARG_TITLE,
    ARG_WHEN,
    ScheduleArgsError,
    parse_create_args,
)
from app.tools.schedule_card import CONFIRM_PROFILE, CONFIRM_TARGET, CONFIRM_USER_CHANGES, verify_confirmation
from app.tools.schedule_constants import (
    LIST_SCOPE_THREAD,
    PROXY_CREATE,
    PROXY_DELETE,
    PROXY_LIST,
    SCHEDULE_ARGUMENT_INVALID,
    SCHEDULE_CONFIRMATION_METADATA_KEY,
    SCHEDULE_CREATE_TOOL_NAME,
    SCHEDULE_DELETE_TOOL_NAME,
    SCHEDULE_LIST_TOOL_NAME,
    SCHEDULE_UNATTENDED_FORBIDDEN,
    ListScope,
    ProfileName,
    TargetName,
    schedule_tools_enabled,
)
from app.tools.schedule_gateway import error_json, run_call, unattended_turn

#: 宿主请求体里 `schedule_args` 之外的字段名（`task_sched/thread/routes.rs`）。
FIELD_UNATTENDED = "unattended"
FIELD_SCOPE = "scope"
FIELD_ID = "id"

UNATTENDED_MESSAGE = "schedules can only be created while the user is present to confirm them; nothing was scheduled"


def _metadata(config: RunnableConfig | None) -> dict[str, Any]:
    raw = (config or {}).get("metadata")
    return dict(raw) if isinstance(raw, dict) else {}


@tool(SCHEDULE_CREATE_TOOL_NAME)
async def schedule_create(
    title: str,
    prompt: str,
    when: dict[str, Any],
    config: RunnableConfig,
    target: TargetName = "origin_thread",
    permission_profile: ProfileName | None = None,
    timezone: str | None = None,
) -> str:
    """Register a scheduled run: at each due time the app sends ``prompt`` to a conversation as a new turn.

    Use this for anything at a specific time, tomorrow or later, recurring, or that must survive an app
    restart. For a short wait whose result you need in this same turn, use sleep instead.

    Every call shows the user a confirmation card (always, whatever the approval settings) listing the next
    3 run times, the full prompt, the destination and the unattended permission profile; the user may change
    the destination and profile there. Nothing is registered unless the user approves. Scheduled runs are
    unattended: nobody is present, so the prompt must be self-contained. The app must stay running; a run
    missed while it was closed is caught up once on the next start if it is at most 7 days late.

    Limits: at most 10 active schedules per conversation and 50 per user; a one-off run at most 15 years
    ahead; intervals at least 1 minute (under 15 minutes is flagged as high frequency on the card). Recurring
    schedules never expire; they stop only when deleted or when the conversation is deleted. Not available in
    unattended runs (SCHEDULE_UNATTENDED_FORBIDDEN).

    Time: the head key ``time`` gives UTC and the user's UTC offset, not local wall-clock time. Prefer
    ``{"in_minutes": N}`` for relative times, or ``at`` with an explicit offset. Always check ``next_runs``
    in the result and tell the user the local times; if they are wrong, delete and register again.

    Args:
        title: short name shown in lists and on the card, at most 40 characters.
        prompt: the instruction delivered at each run, at most 2000 characters; write it so it makes sense
            on its own, without this turn's context.
        when: exactly one of
            ``{"in_minutes": 30}`` once, N minutes from now;
            ``{"at": "2026-12-01T09:00+08:00"}`` once (``YYYY-MM-DDTHH:MM`` with ``+HH:MM`` / ``Z``; without an
            offset it is wall-clock time in ``timezone``);
            ``{"every_minutes": 30}``; ``{"hourly": {"minute": 5, "every_hours": 2}}`` (every_hours 1-23,
            default 1); ``{"daily": "08:30"}``; ``{"weekly": {"days": ["mon", "fri"], "time": "09:00"}}``;
            ``{"monthly": {"day": 31, "time": "09:00"}}`` (clamped to the month's last day);
            ``{"yearly": {"month": 2, "day": 29, "time": "09:00"}}`` (Feb 28 in non-leap years).
        target: ``origin_thread`` (default) continues this conversation; ``new_thread`` starts a fresh
            conversation in the same project for every run.
        permission_profile: suggested unattended profile ``read-only`` / ``workspace-write`` / ``full``; the
            card defaults to it, or to ``read-only`` when omitted. Knowledge base writes run automatically only in
            ``workspace-write`` / ``full``. Some actions are never automatic in any profile (rule proposals,
            installs, login sharing, high-risk focus commands).
        timezone: IANA name such as ``Asia/Shanghai`` for wall-clock rules; omit to use the machine's zone.

    Returns:
        JSON ``{"ok": true, "schedule": {id, title, rule_kind, rule_expr, timezone, target, permission_profile,
        next_runs, rule_summary, high_frequency, ...}, "user_changes": {field: {from, to}}}``; ``user_changes``
        lists what the user changed on the card. On failure ``{"ok": false, "error": {"code", "message"}}``
        with codes such as SCHEDULE_DECLINED (user said no), SCHEDULE_RULE_INVALID, SCHEDULE_IN_PAST,
        SCHEDULE_TOO_FAR, SCHEDULE_INTERVAL_TOO_SHORT, SCHEDULE_LIMIT_THREAD, SCHEDULE_LIMIT_USER,
        SCHEDULE_ARGUMENT_INVALID, SCHEDULE_UNATTENDED_FORBIDDEN.
    """
    metadata = _metadata(config)
    if unattended_turn(metadata):
        return error_json(SCHEDULE_UNATTENDED_FORBIDDEN, UNATTENDED_MESSAGE)
    raw = {
        ARG_TITLE: title,
        ARG_PROMPT: prompt,
        ARG_WHEN: when,
        ARG_TARGET: target,
        ARG_PROFILE: permission_profile,
        ARG_TIMEZONE: timezone,
    }
    try:
        args = parse_create_args(raw)
        proof = verify_confirmation(metadata.get(SCHEDULE_CONFIRMATION_METADATA_KEY), args)
    except ScheduleArgsError as error:
        return error_json(error.code, str(error))
    payload = {
        **args.host_payload(target=proof[CONFIRM_TARGET], permission_profile=proof[CONFIRM_PROFILE]),
        FIELD_UNATTENDED: False,
    }
    return await run_call(PROXY_CREATE, payload, extra={CONFIRM_USER_CHANGES: proof.get(CONFIRM_USER_CHANGES) or {}})


@tool(SCHEDULE_LIST_TOOL_NAME)
async def schedule_list(scope: ListScope = "thread") -> str:
    """List scheduled runs registered with schedule_create.

    Args:
        scope: ``thread`` (default) lists this conversation's schedules; ``all`` lists every schedule of the
            current user across conversations (read-only overview; only this conversation's can be deleted).

    Returns:
        JSON ``{"ok": true, "items": [{id, thread_id, title, prompt, rule_kind, rule_expr, timezone, target,
        permission_profile, status, next_runs, run_count, last_run_at, last_run_status, rule_summary,
        high_frequency, ...}]}``; ``next_runs`` carries local year / month / day / ISO weekday / hour / minute.
        On failure ``{"ok": false, "error": {"code", "message"}}``.
    """
    return await run_call(PROXY_LIST, {FIELD_SCOPE: scope or LIST_SCOPE_THREAD})


@tool(SCHEDULE_DELETE_TOOL_NAME)
async def schedule_delete(id: str) -> str:
    """Delete (cancel) one scheduled run of this conversation by its ``id`` from schedule_list.

    No confirmation card: deleting only stops future runs. Schedules of other conversations cannot be
    deleted from here (they report SCHEDULE_NOT_FOUND); the user can manage them in the task center.

    Args:
        id: the schedule id.

    Returns:
        JSON ``{"ok": true, "deleted": true}``; ``{"ok": false, "error": {"code": "SCHEDULE_NOT_FOUND", ...}}``
        when no such schedule exists in this conversation.
    """
    schedule_id = id.strip() if isinstance(id, str) else ""
    if not schedule_id:
        return error_json(SCHEDULE_ARGUMENT_INVALID, "id must not be empty")
    return await run_call(PROXY_DELETE, {FIELD_ID: schedule_id})


ALL_SCHEDULE_TOOLS: list[BaseTool] = [schedule_create, schedule_list, schedule_delete]


def registered_schedule_tools() -> list[BaseTool]:
    """主图要注册的定时工具：开关关闭时为空（模型看不到，也调不到）。"""
    return list(ALL_SCHEDULE_TOOLS) if schedule_tools_enabled() else []
