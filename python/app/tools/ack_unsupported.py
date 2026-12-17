"""提问卡的 ``frontend_unsupported`` 标记：当前前端处理不了这张卡（不是用户拒绝）。

纯终端客户端画不出凭据卡、密钥卡这类只认确认标记的卡片。认这个标记的前端（宿主在
``hello.host.capabilities`` 里带 ``question.unsupported_marker``）作答时在 ``selected`` 里放
:data:`FRONTEND_UNSUPPORTED`：

- ``ask_user_tool._has_substantive_answer`` 把它当作有效作答（只认确认标记的卡也认它），卡片了结，不空等超时，
  宿主的 ``turn.answer`` 回 ``success: true``；
- ``ask_user`` 交给模型的是 :data:`UNSUPPORTED_NOTICE`，不是「用户拒绝」；
- 其余经 ``dispatch_and_wait`` 弹的卡（密钥、登录态、插件接入、转发、派待办、同事待办、外部审批）用
  :func:`reply_if_marked` / :func:`reply` 回 ``{status: frontend_unsupported, message, ...}``，什么都不执行。

只有自由文本、不带标记的回答照旧处理。
"""

from __future__ import annotations

import json
from collections.abc import Iterable
from typing import Any

#: ``selected`` 里的标记值。
FRONTEND_UNSUPPORTED = "frontend_unsupported"
#: 带标记时给模型的说明。
UNSUPPORTED_NOTICE = "当前前端无法处理此卡，并非用户拒绝；请提示用户到图形版处理。"


def accepting(markers: frozenset[str] | None) -> frozenset[str] | None:
    """只认确认标记的卡片也认 :data:`FRONTEND_UNSUPPORTED`；不是这类卡（``None``）原样返回。"""
    return None if markers is None else markers | {FRONTEND_UNSUPPORTED}


def _answers(answer: str) -> list[dict[str, Any]]:
    try:
        payload = json.loads(answer)
    except (TypeError, ValueError):
        return []
    items = payload.get("answers") if isinstance(payload, dict) else None
    return [item for item in items if isinstance(item, dict)] if isinstance(items, list) else []


def _marked(item: dict[str, Any]) -> bool:
    selected = item.get("selected")
    return isinstance(selected, list) and any(str(value) == FRONTEND_UNSUPPORTED for value in selected)


def unsupported_question_ids(answer: str) -> list[str]:
    """回答里带标记的问题 id（按回答顺序）。"""
    return [str(item.get("question_id") or "") for item in _answers(answer) if _marked(item)]


def is_marked(answer: str | None) -> bool:
    """回答里有题带标记；超时（``None``）不算。"""
    return answer is not None and bool(unsupported_question_ids(answer))


def reply(**extra: Any) -> str:
    """带标记时工具交给模型的结果：``{status, message, **extra}``。"""
    return json.dumps({"status": FRONTEND_UNSUPPORTED, "message": UNSUPPORTED_NOTICE, **extra}, ensure_ascii=False)


def reply_if_marked(answer: str | None, **extra: Any) -> str | None:
    """``dispatch_and_wait`` 的回答带标记时给模型的结果；不带标记（含超时）为 None，照常处理。"""
    return reply(**extra) if is_marked(answer) else None


def card_marker(answer: str | None, question_id: str) -> str | None:
    """只认确认标记的单题卡（secret_env 一族）的作答：超时为 None，带标记为 :data:`FRONTEND_UNSUPPORTED`，
    其余取 *question_id* 那题选中的第一个确认标记（没有时为空串）。"""
    if answer is None:
        return None
    if is_marked(answer):
        return FRONTEND_UNSUPPORTED
    for item in _answers(answer):
        if item.get("question_id") == question_id:
            selected = item.get("selected") or []
            return str(selected[0]) if selected else ""
    return ""


def notice(answer: str, questions: Iterable[dict[str, Any]]) -> str | None:
    """回答带标记时给模型的结果；不带标记时为 None，照常格式化。"""
    marked = set(unsupported_question_ids(answer))
    if not marked:
        return None
    asked = [str(item.get("question") or "") for item in questions if str(item.get("id") or "") in marked]
    return reply(questions=asked)
