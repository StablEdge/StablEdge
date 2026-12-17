"""`schedule_create` 确认卡的元数据（F1 前端据此渲染）、卡上改动的校验与批准证明。

卡片元数据就是确认事件的 `tool_input`（事件 `kind = SCHEDULE_APPROVAL_KIND`），字段见 [`ScheduleCard`]：
接下来几次的本地时间由宿主 preview 算好（带年份、ISO 星期与「距今年数」），这里只补一份 zh-CN
`label` 兜底文案；去处与三档权限给出当前值和可选值，用户改动经审批 `edits` 回传（白名单见
`approval_edits`），这里按词表严格再校验。硬例外预告、保持运行提示、高频提示都是固定文案 + 结构化字段。
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any, TypedDict

from app.agent.services.unattended_policy import (
    HARD_EXCEPTION_BROWSER_LOGIN_SHARING,
    HARD_EXCEPTION_FOCUS_HIGH_RISK_SHELL,
)
from app.tools.schedule_args import ScheduleArgsError, ScheduleCreateArgs
from app.tools.schedule_constants import (
    PROFILE_FULL,
    PROFILE_WORKSPACE_WRITE,
    PROFILES,
    RULE_KIND_ONCE,
    SCHEDULE_ARGUMENT_INVALID,
    SCHEDULE_CARD_VERSION,
    SCHEDULE_DECLINED,
    SCHEDULE_EDIT_PROFILE,
    SCHEDULE_EDIT_TARGET,
    SCHEDULE_EDITABLE_FIELDS,
    TARGETS,
    THREAD_SCHEDULE_MISSED_MAX_AGE_DAYS,
)

logger = logging.getLogger(__name__)

#: 宿主 `SchedulePreview` / `ScheduleNextRun` 的字段名（`task_sched/thread/types.rs`）。
PREVIEW_FIELD = "preview"
PREVIEW_NEXT_RUNS = "next_runs"
PREVIEW_NORMALIZED_RULE = "normalized_rule"
PREVIEW_RULE_SUMMARY = "rule_summary"
PREVIEW_HIGH_FREQUENCY = "high_frequency"
PREVIEW_RUNS_PER_DAY = "runs_per_day"
RULE_KIND_FIELD = "rule_kind"
RULE_TIMEZONE_FIELD = "timezone"
RUN_AT_MS, RUN_YEAR, RUN_MONTH, RUN_DAY = "at_ms", "year", "month", "day"
RUN_WEEKDAY, RUN_HOUR, RUN_MINUTE = "weekday", "hour", "minute"
RUN_YEARS_FROM_NOW, RUN_SHOW_YEARS = "years_from_now", "show_years_from_now"

#: zh-CN 兜底文案（前端有专用卡片时按结构化字段 + i18n 渲染）。
#: ISO 星期 1～7 → 文案（下标 = 星期号 - 1）。
WEEKDAY_LABELS: tuple[str, ...] = ("星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日")
NEXT_RUN_LABEL_TEMPLATE = "{year}年{month}月{day}日 {weekday} {hour:02d}:{minute:02d}"
YEARS_FROM_NOW_TEMPLATE = "（{years} 年后）"
FREQUENCY_NOTICE_TEMPLATE = "每天约跑 {runs} 次"
KEEP_RUNNING_NOTICE = f"应用需保持运行，错过的会在下次启动时补跑一次（{THREAD_SCHEDULE_MISSED_MAX_AGE_DAYS} 天内）"
HARD_EXCEPTION_NOTICE = (
    "到点时无人值守运行，以下操作不会自动执行，会留到你回来处理：（只读档）写知识库、规则提案、"
    "安装 MCP/CLI/Skill、开启登录态共享、专注模式高危命令、（非完全档）写长期记忆"
)

#: 硬例外预告的 kind（与 `unattended_policy` / 确认门硬例外卡同名）；`memory_write` 只在非 full 档被拦，
#: `knowledge_write` 只在只读档被拦（11-23 用户定）。
HARD_EXCEPTION_KNOWLEDGE_WRITE = "knowledge_write"
HARD_EXCEPTION_RULE_PROPOSAL = "rule_proposal"
HARD_EXCEPTION_INSTALL = "install"
HARD_EXCEPTION_MEMORY_WRITE = "memory_write"


class HardExceptionView(TypedDict):
    kind: str
    #: 选了这一档及更高档时该项不被拦（memory_write 是 full，knowledge_write 是 workspace-write）；
    #: 空串表示任何档都拦。
    allowed_profile: str


class NextRunView(TypedDict):
    at_ms: int
    year: int
    month: int
    day: int
    weekday: int
    hour: int
    minute: int
    years_from_now: int
    show_years_from_now: bool
    label: str


class ScheduleCard(TypedDict):
    action_name: str
    card_version: int
    title: str
    prompt: str
    when: dict[str, Any]
    timezone: str
    normalized_rule: dict[str, Any]
    rule_summary: dict[str, Any]
    recurring: bool
    next_runs: list[NextRunView]
    target: str
    target_options: list[str]
    permission_profile: str
    permission_profile_suggested: bool
    permission_profile_options: list[str]
    editable_fields: list[str]
    hard_exceptions: list[HardExceptionView]
    hard_exception_notice: str
    keep_running_notice: str
    missed_max_age_days: int
    high_frequency: bool
    runs_per_day: int | None
    frequency_notice: str


HARD_EXCEPTIONS: tuple[HardExceptionView, ...] = (
    HardExceptionView(kind=HARD_EXCEPTION_KNOWLEDGE_WRITE, allowed_profile=PROFILE_WORKSPACE_WRITE),
    HardExceptionView(kind=HARD_EXCEPTION_RULE_PROPOSAL, allowed_profile=""),
    HardExceptionView(kind=HARD_EXCEPTION_INSTALL, allowed_profile=""),
    HardExceptionView(kind=HARD_EXCEPTION_BROWSER_LOGIN_SHARING, allowed_profile=""),
    HardExceptionView(kind=HARD_EXCEPTION_FOCUS_HIGH_RISK_SHELL, allowed_profile=""),
    HardExceptionView(kind=HARD_EXCEPTION_MEMORY_WRITE, allowed_profile=PROFILE_FULL),
)


def _int(run: Mapping[str, Any], key: str) -> int:
    value = run.get(key)
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


def next_run_view(run: Mapping[str, Any]) -> NextRunView:
    """宿主算好的一次触发 + zh-CN 文案「2039年3月1日 星期二 09:00（13 年后）」。"""
    weekday = _int(run, RUN_WEEKDAY)
    years = _int(run, RUN_YEARS_FROM_NOW)
    show_years = bool(run.get(RUN_SHOW_YEARS))
    label = NEXT_RUN_LABEL_TEMPLATE.format(
        year=_int(run, RUN_YEAR),
        month=_int(run, RUN_MONTH),
        day=_int(run, RUN_DAY),
        weekday=WEEKDAY_LABELS[weekday - 1] if 1 <= weekday <= len(WEEKDAY_LABELS) else "",
        hour=_int(run, RUN_HOUR),
        minute=_int(run, RUN_MINUTE),
    )
    if show_years:
        label += YEARS_FROM_NOW_TEMPLATE.format(years=years)
    return NextRunView(
        at_ms=_int(run, RUN_AT_MS),
        year=_int(run, RUN_YEAR),
        month=_int(run, RUN_MONTH),
        day=_int(run, RUN_DAY),
        weekday=weekday,
        hour=_int(run, RUN_HOUR),
        minute=_int(run, RUN_MINUTE),
        years_from_now=years,
        show_years_from_now=show_years,
        label=label,
    )


def _mapping(value: Any) -> dict[str, Any]:
    return dict(value) if isinstance(value, Mapping) else {}


def build_card(args: ScheduleCreateArgs, preview: Mapping[str, Any]) -> ScheduleCard:
    """把校验后的入参与宿主 preview 组装成确认卡元数据。"""
    rule = _mapping(preview.get(PREVIEW_NORMALIZED_RULE))
    runs = preview.get(PREVIEW_NEXT_RUNS)
    runs_per_day = preview.get(PREVIEW_RUNS_PER_DAY)
    high_frequency = bool(preview.get(PREVIEW_HIGH_FREQUENCY))
    per_day = runs_per_day if isinstance(runs_per_day, int) and not isinstance(runs_per_day, bool) else None
    return ScheduleCard(
        # 动作名只写任务标题：卡头 / 提醒条的标题已是「登记定时任务」，再拼一遍就成了
        # 「登记定时任务 · 登记定时任务：X」（用户 12-01 定）。
        action_name=args.title,
        card_version=SCHEDULE_CARD_VERSION,
        title=args.title,
        prompt=args.prompt,
        when=args.when,
        timezone=str(rule.get(RULE_TIMEZONE_FIELD) or args.timezone or ""),
        normalized_rule=rule,
        rule_summary=_mapping(preview.get(PREVIEW_RULE_SUMMARY)),
        recurring=rule.get(RULE_KIND_FIELD) != RULE_KIND_ONCE,
        next_runs=[next_run_view(run) for run in runs if isinstance(run, Mapping)] if isinstance(runs, list) else [],
        target=args.target,
        target_options=list(TARGETS),
        permission_profile=args.permission_profile,
        permission_profile_suggested=args.profile_suggested,
        permission_profile_options=list(PROFILES),
        editable_fields=list(SCHEDULE_EDITABLE_FIELDS),
        hard_exceptions=[HardExceptionView(**item) for item in HARD_EXCEPTIONS],
        hard_exception_notice=HARD_EXCEPTION_NOTICE,
        keep_running_notice=KEEP_RUNNING_NOTICE,
        missed_max_age_days=THREAD_SCHEDULE_MISSED_MAX_AGE_DAYS,
        high_frequency=high_frequency,
        runs_per_day=per_day,
        frequency_notice=FREQUENCY_NOTICE_TEMPLATE.format(runs=per_day) if high_frequency and per_day else "",
    )


def apply_edits(args: ScheduleCreateArgs, edits: Mapping[str, str]) -> tuple[str, str]:
    """卡上最终的 ``(target, permission_profile)``；改动值不在词表内抛 `ScheduleArgsError`（按不登记处理）。"""
    target = edits.get(SCHEDULE_EDIT_TARGET, args.target)
    profile = edits.get(SCHEDULE_EDIT_PROFILE, args.permission_profile)
    if target not in TARGETS or profile not in PROFILES:
        logger.warning("schedule card returned out-of-vocabulary edits: %s", sorted(edits))
        raise ScheduleArgsError(
            SCHEDULE_ARGUMENT_INVALID, "the confirmation card returned an invalid target or permission_profile"
        )
    return target, profile


#: 批准证明（`SCHEDULE_CONFIRMATION_METADATA_KEY` 的值）的字段名。
CONFIRM_APPROVAL_ID = "approval_id"
CONFIRM_FINGERPRINT = "fingerprint"
CONFIRM_TARGET = "target"
CONFIRM_PROFILE = "permission_profile"
CONFIRM_USER_CHANGES = "user_changes"
#: `user_changes` 里每项改动的前后值。
CHANGE_FROM, CHANGE_TO = "from", "to"


def confirmation(approval_id: str, args: ScheduleCreateArgs, target: str, profile: str) -> dict[str, Any]:
    """确认门批准后的证明：参数指纹 + 卡上最终去处 / 权限档 + 用户改了什么（回给模型看）。"""
    changes = {
        field: {CHANGE_FROM: before, CHANGE_TO: after}
        for field, before, after in (
            (SCHEDULE_EDIT_TARGET, args.target, target),
            (SCHEDULE_EDIT_PROFILE, args.permission_profile, profile),
        )
        if before != after
    }
    return {
        CONFIRM_APPROVAL_ID: approval_id,
        CONFIRM_FINGERPRINT: args.fingerprint(),
        CONFIRM_TARGET: target,
        CONFIRM_PROFILE: profile,
        CONFIRM_USER_CHANGES: changes,
    }


def verify_confirmation(raw: Any, args: ScheduleCreateArgs) -> dict[str, Any]:
    """工具执行前核对证明：没有、或与本次参数对不上都抛 `ScheduleArgsError(SCHEDULE_DECLINED)`。"""
    proof = _mapping(raw)
    if proof.get(CONFIRM_FINGERPRINT) != args.fingerprint():
        raise ScheduleArgsError(
            SCHEDULE_DECLINED, "the user has not approved this schedule on the confirmation card; nothing was scheduled"
        )
    if proof.get(CONFIRM_TARGET) not in TARGETS or proof.get(CONFIRM_PROFILE) not in PROFILES:
        raise ScheduleArgsError(SCHEDULE_ARGUMENT_INVALID, "the approval carries an invalid target or profile")
    return proof
