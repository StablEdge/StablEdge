"""``issue action=decide_external``（0.4.7 P6，方案 §5.4）：同意 / 拒绝一条等本人处理的外部审批。

顺序（fail-closed，宿主是最终裁决，这里只决定先走哪条路）：

1. 本地参数：``intake_id`` / ``issue_id`` 恰好一个，``decision`` 是 approve / reject，拒绝要理由；
2. 远端渠道、任务画布：直接 ``ISSUE_ACTION_NEEDS_CONFIRMATION``，不打宿主；
3. 无人值守或安全确认关着：请宿主 ``mode=execute``（无确认执行，宿主按自己的真值表判、记
   ``confirm_via=none`` + ``confirm_skip``）；宿主回 ``ISSUE_EXT_DECIDE_CARD_REQUIRED``（它认为安全确认开着）
   且有在场本人时改走第 4 步；
4. 其余：请宿主 ``mode=check`` → 之前已定过直接回结果；平台不允许经接口处理回 ``url``；否则出
   ``task_action_confirm`` 卡（``action=decide_external``），本人点了之后前端调 ``issue_ext_decide``
   （``via=agent_card``）执行，这里只收确认标记。

回给模型 JSON：``{"ok": true, "status": "done|handled_by_other|cancelled|failed|timeout", "message", ...}``；
出错 ``{"ok": false, "error": {"code", "message"}}``（平台不允许时另带 ``url``）。
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any
from uuid import uuid4

from app.agent.services.mode_policy import is_remote_surface
from app.agent.services.unattended_policy import current_unattended, is_unattended_metadata
from app.config import config
from app.security_proxy.compat import loopback_client
from app.tools import ack_unsupported, ask_user_tool, issue_ext_context
from app.tools.issue_ext_decide_constants import (
    CARD_DECISION,
    CARD_INTAKE_ID,
    CARD_PLATFORM,
    CARD_PROMPTS,
    CARD_URL,
    DECIDE_REASON_MAX_CHARS,
    DECISION_REJECT,
    DECISIONS,
    EXT_DECIDE_TIMEOUT_SECONDS,
    HOST_FIELD_DECIDABLE,
    HOST_FIELD_DECIDED,
    HOST_FIELD_DUE_AT,
    HOST_FIELD_FROM,
    HOST_FIELD_PLATFORM,
    HOST_FIELD_REPLAYED,
    HOST_FIELD_STATE,
    HOST_FIELD_TITLE,
    HOST_FIELD_URL,
    ISSUE_EXT_DECIDE_CARD_REQUIRED,
    ISSUE_EXT_DECIDE_ROUTE,
    ISSUE_EXT_NOT_DECIDABLE,
    MODE_CHECK,
    MODE_EXECUTE,
    MSG_DECISION_INVALID,
    MSG_EXECUTED,
    MSG_HANDLED_BY_OTHER,
    MSG_NEEDS_CONFIRMATION,
    MSG_NOT_DECIDABLE,
    MSG_REASON_REQUIRED,
    MSG_REPLAYED,
    MSG_TARGET_INVALID,
    STATE_ALREADY_HANDLED,
    STATUS_HANDLED_BY_OTHER,
)
from app.tools.issue_inbox_actions import (
    MSG_CANCELLED,
    MSG_DONE,
    MSG_FAILED,
    MSG_HOST_UNAVAILABLE,
    MSG_TIMEOUT,
    _error,
    _host_message,
    _result,
    host_code,
)
from app.tools.issue_inbox_cards import parse_ack
from app.tools.issue_inbox_constants import (
    CARD_ACTION,
    CARD_ISSUE_ID,
    CARD_PREVIEW,
    CARD_REASON,
    CARD_TASK_ACTION_KEY,
    CARD_THREAD_ID,
    FAILED_CODE_PATTERN,
    INPUT_KIND_TASK_ACTION_CONFIRM,
    ISSUE_ACTION_ARGUMENT_INVALID,
    ISSUE_ACTION_HOST_UNAVAILABLE,
    ISSUE_ACTION_NEEDS_CONFIRMATION,
    PREVIEW_DUE_AT,
    PREVIEW_FROM,
    PREVIEW_TITLE,
    STATUS_CANCELLED,
    STATUS_DONE,
    STATUS_FAILED,
    STATUS_TIMEOUT,
    TASK_ACTION_DONE,
    TASK_ACTION_FAILED,
)

logger = logging.getLogger(__name__)

#: 与 ``tool_confirm`` 同一个键：本轮的安全确认开关（缺省按开着）。
META_SAFETY_CONFIRMATION = "agent_safety_confirmation_enabled"
META_SURFACE = "surface"
META_TASK_BUILDER = "task_builder"
_STATUS_OF_MARKER: dict[str, tuple[str, str]] = {
    TASK_ACTION_DONE: (STATUS_DONE, MSG_DONE),
    TASK_ACTION_FAILED: (STATUS_FAILED, MSG_FAILED),
}
_FAILED_CODE = re.compile(FAILED_CODE_PATTERN)


class DecideHostError(RuntimeError):
    """宿主拒绝；文本是宿主的错误信息（含错误码）。"""


@dataclass(frozen=True)
class DecideArgs:
    """模型给的参数（已去空白、已校验）。"""

    action: str
    decision: str
    intake_id: str = ""
    issue_id: str = ""
    reason: str = ""


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def parse_args(action: str, fields: Mapping[str, Any]) -> tuple[DecideArgs | None, str]:
    """返回 (参数, 问题)；问题非空表示不通过。"""
    intake_id, issue_id = _text(fields.get("intake_id")), _text(fields.get("issue_id"))
    if bool(intake_id) == bool(issue_id):
        return None, MSG_TARGET_INVALID
    decision = _text(fields.get("decision"))
    if decision not in DECISIONS:
        return None, MSG_DECISION_INVALID
    reason = _text(fields.get("reason")) if decision == DECISION_REJECT else ""
    if decision == DECISION_REJECT and not 0 < len(reason) <= DECIDE_REASON_MAX_CHARS:
        return None, MSG_REASON_REQUIRED
    return DecideArgs(action, decision, intake_id, issue_id, reason), ""


async def call_decide(thread_id: str, args: DecideArgs, mode: str) -> dict[str, Any]:
    """POST 到宿主 ``/secure/issue/ext/decide``；宿主拒绝时抛 :class:`DecideHostError`。"""
    body: dict[str, Any] = {"thread_id": thread_id, "decision": args.decision, "mode": mode}
    if args.intake_id:
        body["intake_id"] = args.intake_id
    if args.issue_id:
        body["issue_id"] = args.issue_id
    if args.reason:
        body["reason"] = args.reason
    async with loopback_client() as client:
        resp = await client.post(
            f"{config.rust_security_url.rstrip('/')}{ISSUE_EXT_DECIDE_ROUTE}",
            json=body,
            timeout=EXT_DECIDE_TIMEOUT_SECONDS,
        )
    if resp.is_error:
        raise DecideHostError(_host_message(resp.text) or f"HTTP {resp.status_code}")
    data = resp.json()
    return dict(data) if isinstance(data, dict) else {}


def _metadata(run_config: Any) -> dict[str, Any]:
    metadata = run_config.get("metadata") if isinstance(run_config, Mapping) else None
    return metadata if isinstance(metadata, dict) else {}


def _settled(done: Mapping[str, Any], message: str) -> str:
    """宿主回的决定结果（``IssueExtDecideResult``）→ 回给模型。"""
    if done.get(HOST_FIELD_STATE) == STATE_ALREADY_HANDLED:
        return _result(STATUS_HANDLED_BY_OTHER, MSG_HANDLED_BY_OTHER)
    return _result(STATUS_DONE, MSG_REPLAYED if done.get(HOST_FIELD_REPLAYED) else message)


def _not_decidable(url: Any) -> str:
    body: dict[str, Any] = {"ok": False, "error": {"code": ISSUE_EXT_NOT_DECIDABLE, "message": MSG_NOT_DECIDABLE}}
    if isinstance(url, str) and url:
        body["url"] = url
    return json.dumps(body, ensure_ascii=False)


def _host_failure(action: str, error: Exception) -> str:
    if isinstance(error, DecideHostError):
        message = str(error)
        return _error(host_code(message) or ISSUE_ACTION_HOST_UNAVAILABLE, message)
    logger.warning("issue %s failed: %s", action, type(error).__name__)
    return _error(ISSUE_ACTION_HOST_UNAVAILABLE, MSG_HOST_UNAVAILABLE)


def card_payload(args: DecideArgs, check: Mapping[str, Any], thread_id: str) -> dict[str, Any]:
    """``task_action`` 题面：预览用宿主 check 回包的原文，只给本人看。"""
    due = check.get(HOST_FIELD_DUE_AT)
    payload: dict[str, Any] = {
        CARD_ACTION: args.action,
        CARD_THREAD_ID: thread_id,
        CARD_DECISION: args.decision,
        CARD_PLATFORM: check.get(HOST_FIELD_PLATFORM),
        CARD_URL: check.get(HOST_FIELD_URL),
        CARD_PREVIEW: {
            PREVIEW_TITLE: str(check.get(HOST_FIELD_TITLE) or ""),
            PREVIEW_FROM: str(check.get(HOST_FIELD_FROM) or ""),
            PREVIEW_DUE_AT: due if isinstance(due, int) and not isinstance(due, bool) else None,
        },
    }
    if args.intake_id:
        payload[CARD_INTAKE_ID] = args.intake_id
    if args.issue_id:
        payload[CARD_ISSUE_ID] = args.issue_id
    if args.reason:
        payload[CARD_REASON] = args.reason
    return payload


def build_question(question_id: str, payload: Mapping[str, Any]) -> dict[str, Any]:
    """ask_user 单题：只认确认标记作答（``issue_inbox_actions`` 已登记 ``_ACK_ONLY_MARKERS``）。"""
    title = payload[CARD_PREVIEW][PREVIEW_TITLE]
    return {
        "id": question_id,
        "question": CARD_PROMPTS[payload[CARD_DECISION]].format(title=title),
        "options": [],
        "allow_multiple": False,
        "input_kind": INPUT_KIND_TASK_ACTION_CONFIRM,
        CARD_TASK_ACTION_KEY: dict(payload),
    }


async def _capture(thread_id: str, args: DecideArgs, metadata: Mapping[str, Any], card: Any = None) -> None:
    """P11：出卡 / 无确认执行前打 Agent 上下文包交宿主（失败只记日志，见 ``issue_ext_context``）。"""
    await issue_ext_context.capture(
        thread_id,
        args.decision,
        intake_id=args.intake_id,
        issue_id=args.issue_id,
        metadata=metadata,
        card=card,
    )


async def _run_card(thread_id: str, args: DecideArgs, metadata: Mapping[str, Any] | None = None) -> str:
    try:
        check = await call_decide(thread_id, args, MODE_CHECK)
    except Exception as error:
        return _host_failure(args.action, error)
    decided = check.get(HOST_FIELD_DECIDED)
    if isinstance(decided, Mapping):
        return _settled(decided, MSG_REPLAYED)
    if not check.get(HOST_FIELD_DECIDABLE):
        return _not_decidable(check.get(HOST_FIELD_URL))
    question_id = uuid4().hex
    payload = card_payload(args, check, thread_id)
    await _capture(thread_id, args, metadata or {}, payload)
    answer = await ask_user_tool.dispatch_and_wait(question_id, [build_question(question_id, payload)])
    if answer is None:
        return _result(STATUS_TIMEOUT, MSG_TIMEOUT)
    if unsupported := ack_unsupported.reply_if_marked(answer, ok=True, card=INPUT_KIND_TASK_ACTION_CONFIRM):
        return unsupported  # 前端画不了审批卡：没同意也没拒绝，审批仍等本人处理
    marker, receipt = parse_ack(answer, question_id)
    status, message = _STATUS_OF_MARKER.get(marker, (STATUS_CANCELLED, MSG_CANCELLED))
    if status == STATUS_FAILED:
        found = _FAILED_CODE.match(receipt)
        return _result(status, message, code=found.group(1) if found else "", receipt=receipt)
    if status == STATUS_CANCELLED:
        logger.info("issue %s cancelled on card (question_id=%s)", args.action, question_id)
        return _result(status, message)
    return _result(status, message, receipt=receipt)


async def run_decide_external(thread_id: str, action: str, fields: Mapping[str, Any], run_config: Any) -> str:
    """``decide_external`` 的执行入口；``fields`` 是工具入参（``_IssueInput``）。"""
    args, problem = parse_args(action, fields)
    if args is None:
        return _error(ISSUE_ACTION_ARGUMENT_INVALID, problem)
    metadata = _metadata(run_config)
    if is_remote_surface(str(metadata.get(META_SURFACE) or "")) or metadata.get(META_TASK_BUILDER):
        return _error(ISSUE_ACTION_NEEDS_CONFIRMATION, MSG_NEEDS_CONFIRMATION)
    unattended = bool(current_unattended.get() or is_unattended_metadata(metadata))
    safety_off = not bool(metadata.get(META_SAFETY_CONFIRMATION, True))
    if unattended or safety_off:
        await _capture(thread_id, args, metadata)
        try:
            done = await call_decide(thread_id, args, MODE_EXECUTE)
        except Exception as error:
            card_required = (
                isinstance(error, DecideHostError) and host_code(str(error)) == ISSUE_EXT_DECIDE_CARD_REQUIRED
            )
            if not card_required:
                return _host_failure(action, error)
            if unattended:
                return _error(ISSUE_ACTION_NEEDS_CONFIRMATION, MSG_NEEDS_CONFIRMATION)
        else:
            return _settled(done, MSG_EXECUTED)
    return await _run_card(thread_id, args, metadata)
