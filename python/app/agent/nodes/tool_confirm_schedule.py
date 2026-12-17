"""`schedule_create` 的确认门：先 preview，再出定时确认卡，用户批准后才放行登记。

与通用安全确认分开走，是因为这张卡的规则和别的卡都不一样：

- **始终出卡**：不看 Agent 安全确认开关，也不吃「本轮都允许」「本轮全部允许」——每次登记都是一张
  单次卡（``allow_session_wide=False``），用户必须看清接下来几次的触发时间、完整 prompt、去处和权限档；
- **不限时**：卡片类别是 ``CARD_CATEGORY_SCHEDULE``，一直等到用户作答；
- **无人值守一律拒绝**：没人在场确认，直接回 ``SCHEDULE_UNATTENDED_FORBIDDEN``，不出卡；
- **出卡前先 preview**：规则不合法 / 已过去 / 太远等宿主拒绝原样回给模型，不让用户批一张注定失败的卡。

批准后把参数指纹与卡上最终选定的去处 / 权限档写进 `ToolConfirmationResult.schedule_confirmation`，
工具本体（`schedule_tool.schedule_create`）核对后才调宿主登记。
"""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping
from typing import Any

from app.agent.nodes.tool_confirm_result import ToolConfirmationResult
from app.agent.services.card_timeouts import CARD_CATEGORY_SCHEDULE
from app.agent.services.memory_approval import APPROVAL_SCOPE_SINGLE_CALL
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.config import config as app_config
from app.primitives.config import RunnableConfig
from app.tools.schedule_args import ARG_TIMEZONE, ARG_WHEN, ScheduleArgsError, parse_create_args
from app.tools.schedule_card import PREVIEW_FIELD, apply_edits, build_card, confirmation
from app.tools.schedule_constants import (
    PROXY_PREVIEW,
    SCHEDULE_APPROVAL_KIND,
    SCHEDULE_CREATE_TOOL_NAME,
    SCHEDULE_DECLINED,
    SCHEDULE_UNATTENDED_FORBIDDEN,
)
from app.tools.schedule_gateway import KEY_OK, ScheduleCallError, call_host, error_json, unattended_turn

logger = logging.getLogger(__name__)

__all__ = ["confirm_schedule_create", "is_schedule_create"]

#: 确认事件的附加字段（与规则提案卡同口径：单次、只问一次）。
EVENT_KIND = "kind"
EVENT_APPROVAL_SCOPE = "approval_scope"
EVENT_APPROVAL_MODE = "approval_mode"
APPROVAL_MODE_ONCE = "once"

UNATTENDED_MESSAGE = "no user is present to confirm a schedule in an unattended run; nothing was scheduled"
DECLINED_MESSAGES: Mapping[ApprovalOutcome, str] = {
    ApprovalOutcome.REJECTED: "the user declined this schedule on the confirmation card; nothing was scheduled",
    ApprovalOutcome.TIMEOUT: "the confirmation card was not answered; nothing was scheduled",
}


def is_schedule_create(tool_name: str) -> bool:
    return tool_name == SCHEDULE_CREATE_TOOL_NAME


def _blocked(code: str, message: str) -> ToolConfirmationResult:
    return ToolConfirmationResult(blocked_message=error_json(code, message))


async def confirm_schedule_create(
    args: Mapping[str, Any],
    thread_id: str,
    tool_call_id: str,
    metadata: Mapping[str, Any],
    config: RunnableConfig,
) -> ToolConfirmationResult:
    """preview → 定时确认卡 → 批准证明；任一步不通过都返回阻断回执（JSON，带宿主同名错误码）。"""
    if unattended_turn(metadata):
        return _blocked(SCHEDULE_UNATTENDED_FORBIDDEN, UNATTENDED_MESSAGE)
    try:
        parsed = parse_create_args(args)
    except ScheduleArgsError as error:
        return _blocked(error.code, str(error))
    preview_request: dict[str, Any] = {ARG_WHEN: parsed.when}
    if parsed.timezone:
        preview_request[ARG_TIMEZONE] = parsed.timezone
    try:
        body = await call_host(PROXY_PREVIEW, preview_request, thread_id=thread_id)
    except ScheduleCallError as error:
        return _blocked(error.code, str(error))
    if not body.get(KEY_OK):
        return ToolConfirmationResult(blocked_message=json.dumps(body, ensure_ascii=False))
    preview = body.get(PREVIEW_FIELD)
    card = build_card(parsed, preview if isinstance(preview, Mapping) else {})
    approval_id = f"{thread_id}:{SCHEDULE_CREATE_TOOL_NAME}:{tool_call_id}"
    outcome = await permission_manager.request_approval_outcome(
        approval_id=approval_id,
        tool_name=SCHEDULE_CREATE_TOOL_NAME,
        tool_input=dict(card),
        config=config,
        event_extra={
            EVENT_KIND: SCHEDULE_APPROVAL_KIND,
            EVENT_APPROVAL_SCOPE: APPROVAL_SCOPE_SINGLE_CALL,
            EVENT_APPROVAL_MODE: APPROVAL_MODE_ONCE,
        },
        timeout_seconds=app_config.approval_timeout_seconds,
        allow_session_wide=False,
        session_key=SCHEDULE_CREATE_TOOL_NAME,
        turn_wide_allowed=False,
        timeout_category=CARD_CATEGORY_SCHEDULE,
    )
    if outcome is not ApprovalOutcome.APPROVED:
        logger.info("schedule card %s not approved: %s", approval_id, outcome)
        return _blocked(SCHEDULE_DECLINED, DECLINED_MESSAGES.get(outcome, DECLINED_MESSAGES[ApprovalOutcome.REJECTED]))
    try:
        target, profile = apply_edits(parsed, permission_manager.take_edits(approval_id))
    except ScheduleArgsError as error:
        return _blocked(error.code, str(error))
    return ToolConfirmationResult(schedule_confirmation=confirmation(approval_id, parsed, target, profile))
