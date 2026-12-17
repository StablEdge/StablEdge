"""``issue`` 工具「同事待办」七个动作的执行入口（同事三线接口 v1 §2.2、§2.3）。

- 三个只读列表：转调宿主 ``/secure/issue/inbox``，返回纯文本（:mod:`issue_inbox_render`）。
- 四个会动手的动作：先拒绝没有在场用户的场合（无人值守、远程渠道、任务画布），再请宿主校验条目
  还在等本人处理，然后出 ``task_action_confirm`` 卡等本人点；sidecar 自己不发任何写请求。
  回给模型 JSON：``{"ok": true, "status": "done|cancelled|failed|timeout", "code"?, "message", "receipt"?}``，
  出错时 ``{"ok": false, "error": {"code", "message"}}``。
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Mapping
from typing import Any
from uuid import uuid4

from app.agent.services.present_user import needs_present_user
from app.config import config
from app.security_proxy.compat import loopback_client
from app.tools import ack_unsupported, ask_user_tool
from app.tools.issue_inbox_cards import CardArgs, build_question, card_payload, parse_ack, validate
from app.tools.issue_inbox_constants import (
    ACTION_ACCEPT,
    DEFAULT_TO_THREAD,
    FAILED_CODE_PATTERN,
    HOST_ACTION_INBOX_ITEM,
    HOST_ACTION_REVIEW_ITEM,
    HOST_ERROR_CODE_PATTERN,
    HOST_INTENT_ACCEPT,
    HOST_INTENT_DECLINE,
    INBOX_ITEM_ACTIONS,
    INBOX_LIST_ACTIONS,
    INBOX_REQUEST_TIMEOUT_SECONDS,
    INPUT_KIND_TASK_ACTION_CONFIRM,
    ISSUE_ACTION_ARGUMENT_INVALID,
    ISSUE_ACTION_HOST_UNAVAILABLE,
    ISSUE_ACTION_NEEDS_CONFIRMATION,
    ISSUE_INBOX_ROUTE,
    LIST_LIMIT_MAX,
    LIST_LIMIT_MIN,
    STATUS_CANCELLED,
    STATUS_DONE,
    STATUS_FAILED,
    STATUS_TIMEOUT,
    TASK_ACTION_DONE,
    TASK_ACTION_FAILED,
    TASK_ACTION_MARKERS,
)
from app.tools.issue_inbox_render import render_list

logger = logging.getLogger(__name__)

# 只接受确认标记作答：没有 task_action_* 标记的提交不算答完；free_text 只当回执摘要（或失败时的错误码）。
ask_user_tool._ACK_ONLY_MARKERS.setdefault(INPUT_KIND_TASK_ACTION_CONFIRM, TASK_ACTION_MARKERS)

MSG_NEEDS_CONFIRMATION = (
    "这个动作要本人在确认卡上点，现在没有在场的用户（无人值守、远程渠道或任务画布）。不要重试，请告诉用户去待办页处理。"
)
MSG_HOST_UNAVAILABLE = "任务服务暂时不可用。"
MSG_DONE = "本人已在确认卡上确认，已执行。"
MSG_CANCELLED = "本人在确认卡上取消了，什么都没做。不要换个说法再出卡。"
MSG_FAILED = "本人已确认，但执行失败了；把错误码告诉用户，请本人去待办页处理。"
MSG_TIMEOUT = "确认卡超时没人点，什么都没做。"
_STATUS_OF_MARKER: dict[str, tuple[str, str]] = {
    TASK_ACTION_DONE: (STATUS_DONE, MSG_DONE),
    TASK_ACTION_FAILED: (STATUS_FAILED, MSG_FAILED),
}
_HOST_CODE = re.compile(HOST_ERROR_CODE_PATTERN)
_FAILED_CODE = re.compile(FAILED_CODE_PATTERN)


class InboxHostError(RuntimeError):
    """宿主拒绝；文本是宿主的错误信息（含错误码）。"""


async def call_inbox(thread_id: str, payload: Mapping[str, Any]) -> dict[str, Any]:
    """POST 到宿主 ``/secure/issue/inbox``；宿主拒绝时抛 :class:`InboxHostError`。"""
    body = {"thread_id": thread_id, **payload}
    async with loopback_client() as client:
        resp = await client.post(
            f"{config.rust_security_url.rstrip('/')}{ISSUE_INBOX_ROUTE}",
            json=body,
            timeout=INBOX_REQUEST_TIMEOUT_SECONDS,
        )
    if resp.is_error:
        raise InboxHostError(_host_message(resp.text) or f"HTTP {resp.status_code}")
    data = resp.json()
    return dict(data) if isinstance(data, dict) else {}


def _host_message(text: str) -> str:
    """宿主统一错误体 ``{"success": false, "error": {"message"}}`` 里的信息；不是 JSON 时原样返回。"""
    try:
        error = json.loads(text).get("error")
    except (TypeError, ValueError, AttributeError):
        return text.strip()
    message = error.get("message") if isinstance(error, Mapping) else None
    return str(message).strip() if message else text.strip()


def host_code(message: str) -> str:
    found = _HOST_CODE.search(message)
    return found.group(1) if found else ""


def _error(code: str, message: str) -> str:
    return json.dumps({"ok": False, "error": {"code": code, "message": message}}, ensure_ascii=False)


def _result(status: str, message: str, code: str = "", receipt: str = "") -> str:
    result: dict[str, Any] = {"ok": True, "status": status, "message": message}
    if code:
        result["code"] = code
    if receipt:
        result["receipt"] = receipt
    return json.dumps(result, ensure_ascii=False)


async def run_list(thread_id: str, action: str, limit: int | None) -> str:
    """三个只读列表；返回纯文本或 ``Error: ...``。"""
    payload: dict[str, Any] = {"action": action}
    if limit is not None:
        payload["limit"] = max(LIST_LIMIT_MIN, min(LIST_LIMIT_MAX, limit))
    try:
        data = await call_inbox(thread_id, payload)
    except InboxHostError as error:
        return f"Error: {error}"
    except Exception as error:
        logger.warning("issue %s failed: %s", action, type(error).__name__)
        return f"Error: {MSG_HOST_UNAVAILABLE}"
    return render_list(action, data)


def present_user(run_config: Any) -> bool:
    """有在场用户能点卡；和 ``share_with_colleague`` 同一套判定（无人值守、远程面、任务画布都不算）。"""
    metadata = run_config.get("metadata") if isinstance(run_config, Mapping) else None
    return not needs_present_user(metadata if isinstance(metadata, dict) else {})


async def run_inbox(thread_id: str, action: str, fields: Mapping[str, Any], run_config: Any) -> str:
    """``issue`` 工具七个「同事待办」动作的总入口；``fields`` 是工具入参（``_IssueInput``）。"""
    if action in INBOX_LIST_ACTIONS:
        limit = fields.get("limit")
        return await run_list(thread_id, action, limit if isinstance(limit, int) else None)
    args = CardArgs(
        action=action,
        item_key=str(fields.get("item_key") or "").strip(),
        issue_id=str(fields.get("issue_id") or "").strip(),
        reason=str(fields.get("reason") or "").strip(),
        comment=str(fields.get("comment") or "").strip(),
        to_thread=str(fields.get("to_thread") or "").strip(),
    )
    return await run_card(thread_id, args, present_user(run_config))


def _check_payload(args: CardArgs) -> dict[str, Any]:
    if args.action in INBOX_ITEM_ACTIONS:
        intent = HOST_INTENT_ACCEPT if args.action == ACTION_ACCEPT else HOST_INTENT_DECLINE
        return {"action": HOST_ACTION_INBOX_ITEM, "item_key": args.item_key, "intent": intent}
    return {"action": HOST_ACTION_REVIEW_ITEM, "issue_id": args.issue_id}


async def run_card(thread_id: str, args: CardArgs, has_user: bool) -> str:
    """四个会动手的动作：校验后出确认卡，等本人点；本人点了之后由前端执行。"""
    if not has_user:
        return _error(ISSUE_ACTION_NEEDS_CONFIRMATION, MSG_NEEDS_CONFIRMATION)
    problem = validate(args)
    if problem:
        return _error(ISSUE_ACTION_ARGUMENT_INVALID, problem)
    try:
        host = await call_inbox(thread_id, _check_payload(args))
    except InboxHostError as error:
        message = str(error)
        return _error(host_code(message) or ISSUE_ACTION_HOST_UNAVAILABLE, message)
    except Exception as error:
        logger.warning("issue %s precheck failed: %s", args.action, type(error).__name__)
        return _error(ISSUE_ACTION_HOST_UNAVAILABLE, MSG_HOST_UNAVAILABLE)
    question_id = uuid4().hex
    payload = card_payload(args, host, thread_id, args.to_thread or DEFAULT_TO_THREAD)
    answer = await ask_user_tool.dispatch_and_wait(question_id, [build_question(question_id, payload)])
    if answer is None:
        return _result(STATUS_TIMEOUT, MSG_TIMEOUT)
    # 前端画不了确认卡：条目仍等本人处理，什么都没做，也不是本人取消。
    if unsupported := ack_unsupported.reply_if_marked(answer, ok=True, card=INPUT_KIND_TASK_ACTION_CONFIRM):
        return unsupported
    marker, receipt = parse_ack(answer, question_id)
    status, message = _STATUS_OF_MARKER.get(marker, (STATUS_CANCELLED, MSG_CANCELLED))
    if status == STATUS_FAILED:
        found = _FAILED_CODE.match(receipt)
        return _result(status, message, code=found.group(1) if found else "", receipt=receipt)
    if status == STATUS_CANCELLED:
        logger.info("issue %s cancelled on card (question_id=%s)", args.action, question_id)
        return _result(status, message)
    return _result(status, message, receipt=receipt)
