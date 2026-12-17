"""``issue create assignee=colleague``：出派待办确认卡（``task_dispatch_confirm``，同事三线接口 §2.1、§3.2）。

sidecar 不建任务、不派任务：只校验参数、出卡、等本人点。本人在卡上确认（可改同事、标题）后，
前端按「新建任务时选了同事」同一条路（先按自己建，再派给同事，每人一份）执行，回确认标记：
``task_dispatched``（至少派出一人；free_text 是逐人回执 JSON）/ ``task_dispatch_cancelled``。

回给模型 JSON：``{"ok": true, "status": "dispatched|partial|cancelled|timeout", "message", "receipts"?}``，
出错时 ``{"ok": false, "error": {"code", "message"}}``（错误码与「同事待办」动作共用）。
"""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping
from typing import Any
from uuid import uuid4

from pydantic import BaseModel, Field

from app.tools import ack_unsupported, ask_user_tool
from app.tools.issue_constants import REVIEWER_AGENT
from app.tools.issue_dispatch_constants import (
    CARD_ACCEPTANCE,
    CARD_COLLEAGUES,
    CARD_DESCRIPTION,
    CARD_DUE_AT,
    CARD_PRIORITY,
    CARD_TASK_DISPATCH_KEY,
    CARD_THREAD_ID,
    CARD_TITLE,
    COLLEAGUE_NAME,
    COLLEAGUE_NAME_MAX_CHARS,
    COLLEAGUE_USER_UUID,
    COLLEAGUE_UUID_MAX_CHARS,
    COLLEAGUES_MAX,
    COLLEAGUES_MIN,
    INPUT_KIND_TASK_DISPATCH_CONFIRM,
    RECEIPT_CODE,
    RECEIPT_ISSUE_ID,
    RECEIPT_NAME,
    RECEIPT_RESULT,
    RESULT_DISPATCHED,
    RESULT_FAILED,
    STATUS_CANCELLED,
    STATUS_DISPATCHED,
    STATUS_FAILED,
    STATUS_PARTIAL,
    STATUS_TIMEOUT,
    TASK_DISPATCH_MARKERS,
    TASK_DISPATCHED,
)
from app.tools.issue_inbox_actions import present_user
from app.tools.issue_inbox_constants import ISSUE_ACTION_ARGUMENT_INVALID, ISSUE_ACTION_NEEDS_CONFIRMATION

logger = logging.getLogger(__name__)

# 只接受确认标记作答：free_text 只当逐人回执。
ask_user_tool._ACK_ONLY_MARKERS.setdefault(INPUT_KIND_TASK_DISPATCH_CONFIRM, TASK_DISPATCH_MARKERS)

CARD_PROMPT = "Agent 请你确认：把「{title}」派给 {names}"
NAME_SEPARATOR = "、"
MIRROR_SEPARATOR = " · "
MSG_NEEDS_CONFIRMATION = (
    "派待办给同事要本人在确认卡上点，现在没有在场的用户（无人值守、远程渠道或任务画布）。"
    "不要重试，请告诉用户去待办页新建任务并选同事。"
)
MSG_TITLE_MISSING = "create 需要 title。"
MSG_COLLEAGUES_COUNT = "assignee=colleague 时 colleagues 要有 {low}～{high} 位同事（每人一份）。"
MSG_COLLEAGUE_NAME = "colleagues 里每位同事都要有 name（@ 过的同事同时带上 user_uuid）。"
MSG_CONFLICT = "assignee=colleague 不能和 sync_to、assignee_thread_id 或 reviewer=agent 一起用。"
MSG_DISPATCHED = "本人已在确认卡上确认，任务已派给同事（每人一份）；同事接受后在待办里能看到进展。"
MSG_PARTIAL = "本人已确认，但只派出了一部分；没派出的任务留在本人名下，把回执里失败的人告诉用户。"
MSG_FAILED = "本人已确认，但一个都没派出去；已建好的任务留在本人名下（见回执）。不要重新出卡，告诉用户原因。"
MSG_CANCELLED = "本人在确认卡上取消了，什么都没派。不要换个说法再出卡。"
MSG_TIMEOUT = "确认卡超时没人点，什么都没派。"


class ColleagueRef(BaseModel):
    """create 派给的一位同事：``name`` 必填；从 @ 来的同事再带 ``user_uuid``，卡片按它直接选中。"""

    user_uuid: str = Field(default="", description="Colleague user id from the mention list, if known")
    name: str = Field(default="", description="Colleague display name")


def clean_colleagues(raw: Any) -> list[dict[str, str]]:
    """去空白、名字截断、超长 uuid 丢掉；按 uuid（没有时按名字）去重，保持原顺序。"""
    seen: set[str] = set()
    result: list[dict[str, str]] = []
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, Mapping):
            continue
        name = str(item.get(COLLEAGUE_NAME) or "").strip()[:COLLEAGUE_NAME_MAX_CHARS]
        uuid = str(item.get(COLLEAGUE_USER_UUID) or "").strip()
        uuid = uuid if len(uuid) <= COLLEAGUE_UUID_MAX_CHARS else ""
        if not name and not uuid:
            continue
        key = uuid or name.casefold()
        if key in seen:
            continue
        seen.add(key)
        result.append({COLLEAGUE_USER_UUID: uuid, COLLEAGUE_NAME: name})
    return result


def validate(fields: Mapping[str, Any], colleagues: list[dict[str, str]]) -> str:
    """本地能判断的参数问题；返回空串表示通过。"""
    if not str(fields.get("title") or "").strip():
        return MSG_TITLE_MISSING
    if not COLLEAGUES_MIN <= len(colleagues) <= COLLEAGUES_MAX:
        return MSG_COLLEAGUES_COUNT.format(low=COLLEAGUES_MIN, high=COLLEAGUES_MAX)
    if any(not item[COLLEAGUE_NAME] for item in colleagues):
        return MSG_COLLEAGUE_NAME
    conflict = (
        str(fields.get("sync_to") or "").strip()
        or str(fields.get("assignee_thread_id") or "").strip()
        or fields.get("reviewer") == REVIEWER_AGENT
    )
    return MSG_CONFLICT if conflict else ""


def card_payload(fields: Mapping[str, Any], colleagues: list[dict[str, str]], thread_id: str) -> dict[str, Any]:
    """``task_dispatch`` 题面（接口 §3.2）；没给的截止、优先级不写键。"""
    payload: dict[str, Any] = {
        CARD_COLLEAGUES: colleagues,
        CARD_TITLE: str(fields.get("title") or "").strip(),
        CARD_DESCRIPTION: str(fields.get("description") or ""),
        CARD_ACCEPTANCE: str(fields.get("acceptance") or ""),
        CARD_THREAD_ID: thread_id,
    }
    for key in (CARD_DUE_AT, CARD_PRIORITY):
        value = fields.get(key)
        if isinstance(value, int) and not isinstance(value, bool):
            payload[key] = value
    return payload


def _names(payload: Mapping[str, Any]) -> str:
    colleagues = payload.get(CARD_COLLEAGUES)
    rows = colleagues if isinstance(colleagues, list) else []
    return NAME_SEPARATOR.join(str(item.get(COLLEAGUE_NAME) or "") for item in rows if isinstance(item, Mapping))


def build_question(question_id: str, payload: Mapping[str, Any]) -> dict[str, Any]:
    """ask_user 单题：只认确认标记作答（``_ACK_ONLY_MARKERS``）。"""
    return {
        "id": question_id,
        "question": CARD_PROMPT.format(title=payload[CARD_TITLE], names=_names(payload)),
        "options": [],
        "allow_multiple": False,
        "input_kind": INPUT_KIND_TASK_DISPATCH_CONFIRM,
        CARD_TASK_DISPATCH_KEY: dict(payload),
    }


def mirror_summary(question: Mapping[str, Any]) -> str:
    """待确定面板镜像的摘要：「同事名 · 标题」（不含描述）；不是本卡时返回空串。"""
    spec = question.get(CARD_TASK_DISPATCH_KEY)
    if not isinstance(spec, Mapping):
        return ""
    parts = [_names(spec), str(spec.get(CARD_TITLE) or "")]
    return MIRROR_SEPARATOR.join(part for part in parts if part)


def parse_answer(answer: str, question_id: str) -> tuple[str, str]:
    """从卡片作答里取 (确认标记, 回执 JSON)。不截断：十人回执可能超过通用回执上限，截断会弄坏 JSON。"""
    try:
        payload = json.loads(answer)
    except (TypeError, ValueError):
        return "", ""
    answers = payload.get("answers") if isinstance(payload, dict) else None
    for item in answers if isinstance(answers, list) else []:
        if isinstance(item, dict) and item.get("question_id") == question_id:
            selected = item.get("selected") or []
            return (str(selected[0]) if selected else ""), str(item.get("free_text") or "")
    return "", ""


def parse_receipts(receipt: str) -> list[dict[str, str]]:
    """卡片 free_text 里的逐人回执；不是 JSON 数组时返回空表（只回状态，不编造回执）。"""
    try:
        rows = json.loads(receipt)
    except (TypeError, ValueError):
        return []
    result: list[dict[str, str]] = []
    for row in (rows if isinstance(rows, list) else [])[:COLLEAGUES_MAX]:
        if not isinstance(row, Mapping):
            continue
        outcome = RESULT_DISPATCHED if row.get(RECEIPT_RESULT) == RESULT_DISPATCHED else RESULT_FAILED
        item = {RECEIPT_NAME: str(row.get(RECEIPT_NAME) or ""), RECEIPT_RESULT: outcome}
        for key in (RECEIPT_ISSUE_ID, RECEIPT_CODE):
            if value := str(row.get(key) or ""):
                item[key] = value
        result.append(item)
    return result


def _error(code: str, message: str) -> str:
    return json.dumps({"ok": False, "error": {"code": code, "message": message}}, ensure_ascii=False)


def _result(status: str, message: str, receipts: list[dict[str, str]] | None = None) -> str:
    result: dict[str, Any] = {"ok": True, "status": status, "message": message}
    if receipts:
        result["receipts"] = receipts
    return json.dumps(result, ensure_ascii=False)


def _dispatched(receipt: str) -> str:
    """按回执分全部 / 部分 / 一个都没派出；没有回执时只认标记（全部派出）。"""
    receipts = parse_receipts(receipt)
    sent = sum(item[RECEIPT_RESULT] == RESULT_DISPATCHED for item in receipts)
    if receipts and not sent:
        return _result(STATUS_FAILED, MSG_FAILED, receipts)
    if sent < len(receipts):
        return _result(STATUS_PARTIAL, MSG_PARTIAL, receipts)
    return _result(STATUS_DISPATCHED, MSG_DISPATCHED, receipts)


async def run_dispatch(thread_id: str, fields: Mapping[str, Any], run_config: Any) -> str:
    """create 派给同事的入口；``fields`` 是工具入参（``_IssueInput.model_dump()``）。"""
    if not present_user(run_config):
        return _error(ISSUE_ACTION_NEEDS_CONFIRMATION, MSG_NEEDS_CONFIRMATION)
    colleagues = clean_colleagues(fields.get(CARD_COLLEAGUES))
    problem = validate(fields, colleagues)
    if problem:
        return _error(ISSUE_ACTION_ARGUMENT_INVALID, problem)
    question_id = uuid4().hex
    payload = card_payload(fields, colleagues, thread_id)
    answer = await ask_user_tool.dispatch_and_wait(question_id, [build_question(question_id, payload)])
    if answer is None:
        return _result(STATUS_TIMEOUT, MSG_TIMEOUT)
    # 前端画不了派待办卡：什么都没建、没派，也不是本人取消。
    if unsupported := ack_unsupported.reply_if_marked(answer, ok=True, card=INPUT_KIND_TASK_DISPATCH_CONFIRM):
        return unsupported
    marker, receipt = parse_answer(answer, question_id)
    if marker == TASK_DISPATCHED:
        return _dispatched(receipt)
    logger.info("issue create dispatch cancelled on card (question_id=%s)", question_id)
    return _result(STATUS_CANCELLED, MSG_CANCELLED)


__all__ = [
    "ColleagueRef",
    "build_question",
    "card_payload",
    "clean_colleagues",
    "mirror_summary",
    "parse_answer",
    "parse_receipts",
    "run_dispatch",
    "validate",
]
