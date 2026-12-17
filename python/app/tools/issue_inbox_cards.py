"""``issue`` 工具四个会动手的动作（accept / decline / approve / return）的确认卡：纯函数，不发请求。

卡片题面（``questions[0].task_action``，接口 v1 §3.3）由宿主出卡前校验的回包拼成：预览（标题、来自谁、
截止时间）用宿主给的原文 ``card``，只给本人看，不回给模型；「接受后的执行方式」用宿主现算的
``exec_preview``，Agent 的参数改不了它。本人在卡上点了之后，前端调待办页同一套命令执行，只回确认标记：
``task_action_done`` / ``task_action_cancelled`` / ``task_action_failed``（free_text 是回执或错误码）。
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from app.tools.issue_ext_decide_constants import ACTION_DECIDE_EXTERNAL
from app.tools.issue_ext_decide_constants import MIRROR_LABEL as DECIDE_EXTERNAL_MIRROR_LABEL
from app.tools.issue_inbox_constants import (
    ACTION_ACCEPT,
    ACTION_APPROVE,
    ACTION_DECLINE,
    ACTION_RETURN,
    CARD_ACTION,
    CARD_COMMENT,
    CARD_EXEC_PREVIEW,
    CARD_ISSUE_ID,
    CARD_ITEM_KEY,
    CARD_PREVIEW,
    CARD_REASON,
    CARD_REVIEW_VIA,
    CARD_SOURCE,
    CARD_TASK_ACTION_KEY,
    CARD_THREAD_ID,
    CARD_TO_THREAD,
    CARD_WOULD_ACCEPT,
    COMMENT_MAX_CHARS,
    INBOX_ITEM_ACTIONS,
    INBOX_REVIEW_ACTIONS,
    INPUT_KIND_TASK_ACTION_CONFIRM,
    ITEM_WOULD_ACCEPT,
    PREVIEW_DUE_AT,
    PREVIEW_FROM,
    PREVIEW_TITLE,
    REASON_MAX_CHARS,
    REASON_REQUIRED_ACTIONS,
    RECEIPT_MAX_CHARS,
    TO_THREADS,
)

#: 卡片标题（题面 ``question``），``{title}`` 是预览标题原文。
CARD_PROMPTS: dict[str, str] = {
    ACTION_ACCEPT: "Agent 请你确认：接受「{title}」",
    ACTION_DECLINE: "Agent 请你确认：拒绝「{title}」",
    ACTION_APPROVE: "Agent 请你确认：批准「{title}」的交付",
    ACTION_RETURN: "Agent 请你确认：退回「{title}」",
}
MSG_ITEM_KEY_MISSING = "{action} 需要 item_key（先用 list_inbox 查，传方括号里的值）。"
MSG_ISSUE_ID_MISSING = "{action} 需要 issue_id（先用 list_review 查，传方括号里的值）。"
MSG_REASON_MISSING = "{action} 需要 reason（会给对方看）。"
MSG_REASON_TOO_LONG = "reason 最多 {limit} 字。"
MSG_COMMENT_TOO_LONG = "comment 最多 {limit} 字。"
MSG_TO_THREAD_INVALID = "to_thread 只能是 {choices}。"
MSG_COMMENT_ONLY_APPROVE = "comment 只用于 approve。"
MSG_TO_THREAD_ONLY_ACCEPT = "to_thread 只用于 accept。"
#: 待确定面板镜像摘要里的动作名。
MIRROR_ACTION_LABELS: dict[str, str] = {
    ACTION_ACCEPT: "接受",
    ACTION_DECLINE: "拒绝",
    ACTION_APPROVE: "批准",
    ACTION_RETURN: "退回",
    ACTION_DECIDE_EXTERNAL: DECIDE_EXTERNAL_MIRROR_LABEL,
}
MIRROR_SUMMARY_SEPARATOR = " · "


@dataclass(frozen=True)
class CardArgs:
    """模型给的动作参数（已去空白）。"""

    action: str
    item_key: str = ""
    issue_id: str = ""
    reason: str = ""
    comment: str = ""
    to_thread: str = ""


def validate(args: CardArgs) -> str:
    """本地能判断的参数问题；返回空串表示通过。"""
    if args.action in INBOX_ITEM_ACTIONS and not args.item_key:
        return MSG_ITEM_KEY_MISSING.format(action=args.action)
    if args.action in INBOX_REVIEW_ACTIONS and not args.issue_id:
        return MSG_ISSUE_ID_MISSING.format(action=args.action)
    if args.action in REASON_REQUIRED_ACTIONS and not args.reason:
        return MSG_REASON_MISSING.format(action=args.action)
    if len(args.reason) > REASON_MAX_CHARS:
        return MSG_REASON_TOO_LONG.format(limit=REASON_MAX_CHARS)
    if args.comment and args.action != ACTION_APPROVE:
        return MSG_COMMENT_ONLY_APPROVE
    if len(args.comment) > COMMENT_MAX_CHARS:
        return MSG_COMMENT_TOO_LONG.format(limit=COMMENT_MAX_CHARS)
    if args.to_thread and args.action != ACTION_ACCEPT:
        return MSG_TO_THREAD_ONLY_ACCEPT
    if args.to_thread and args.to_thread not in TO_THREADS:
        return MSG_TO_THREAD_INVALID.format(choices=" / ".join(TO_THREADS))
    return ""


def _preview(card: Any) -> dict[str, Any]:
    card = card if isinstance(card, Mapping) else {}
    due = card.get(PREVIEW_DUE_AT)
    return {
        PREVIEW_TITLE: str(card.get(PREVIEW_TITLE) or ""),
        PREVIEW_FROM: str(card.get(PREVIEW_FROM) or ""),
        PREVIEW_DUE_AT: due if isinstance(due, int) and not isinstance(due, bool) else None,
    }


def card_payload(args: CardArgs, host: Mapping[str, Any], thread_id: str, to_thread: str) -> dict[str, Any]:
    """``task_action`` 题面。``host`` 是宿主 ``inbox_item`` / ``review_item`` 的回包。"""
    payload: dict[str, Any] = {
        CARD_ACTION: args.action,
        CARD_THREAD_ID: thread_id,
        CARD_PREVIEW: _preview(host.get("card")),
    }
    if args.action in INBOX_ITEM_ACTIONS:
        item = host.get("item") if isinstance(host.get("item"), Mapping) else {}
        payload[CARD_ITEM_KEY] = args.item_key
        payload[CARD_SOURCE] = item.get("source")
        if args.action == ACTION_ACCEPT:
            payload[CARD_TO_THREAD] = to_thread
            payload[CARD_EXEC_PREVIEW] = item.get("exec_preview")
            payload[CARD_WOULD_ACCEPT] = bool(item.get(ITEM_WOULD_ACCEPT))
    else:
        issue = host.get("issue") if isinstance(host.get("issue"), Mapping) else {}
        payload[CARD_ISSUE_ID] = args.issue_id
        payload[CARD_REVIEW_VIA] = issue.get("review_via")
    if args.reason:
        payload[CARD_REASON] = args.reason
    if args.comment:
        payload[CARD_COMMENT] = args.comment
    return payload


def build_question(question_id: str, payload: Mapping[str, Any]) -> dict[str, Any]:
    """ask_user 单题：只认确认标记作答（``_ACK_ONLY_MARKERS``）。"""
    title = payload[CARD_PREVIEW][PREVIEW_TITLE]
    return {
        "id": question_id,
        "question": CARD_PROMPTS[payload[CARD_ACTION]].format(title=title),
        "options": [],
        "allow_multiple": False,
        "input_kind": INPUT_KIND_TASK_ACTION_CONFIRM,
        CARD_TASK_ACTION_KEY: dict(payload),
    }


def mirror_summary(question: Mapping[str, Any]) -> str:
    """待确定面板镜像的摘要：「动作 · 标题」（不含理由、留言）；不是本卡时返回空串。"""
    spec = question.get(CARD_TASK_ACTION_KEY)
    if not isinstance(spec, Mapping):
        return ""
    preview = spec.get(CARD_PREVIEW) if isinstance(spec.get(CARD_PREVIEW), Mapping) else {}
    parts = [MIRROR_ACTION_LABELS.get(str(spec.get(CARD_ACTION) or ""), ""), str(preview.get(PREVIEW_TITLE) or "")]
    return MIRROR_SUMMARY_SEPARATOR.join(part for part in parts if part)


def parse_ack(answer: str, question_id: str) -> tuple[str, str]:
    """从卡片作答里取 (确认标记, 回执摘要 / 错误码)；回执截到 ``RECEIPT_MAX_CHARS``。"""
    try:
        payload = json.loads(answer)
    except (TypeError, ValueError):
        return "", ""
    answers = payload.get("answers") if isinstance(payload, dict) else None
    for item in answers if isinstance(answers, list) else []:
        if isinstance(item, dict) and item.get("question_id") == question_id:
            selected = item.get("selected") or []
            receipt = str(item.get("free_text") or "")[:RECEIPT_MAX_CHARS]
            return (str(selected[0]) if selected else ""), receipt
    return "", ""
