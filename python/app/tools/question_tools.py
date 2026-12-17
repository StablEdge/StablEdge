"""待确定表的三个工具：question_ask / question_list / question_resolve（Q56，提问归属方案 §2）。

description 只写怎么调用；什么时候用、禁止什么在 system 快照键 `question_rules` 里。
只在本轮 `question_scope.eligible` 为真的主 Agent 工具面里出现（`question_scope`）；执行时再守一次门：
子代理一律拒绝，不在适用范围拒绝。提问方身份由运行时填写，见 `question_gateway`。
"""

from __future__ import annotations

from typing import Any, Literal

from app.primitives.config import RunnableConfig
from app.primitives.tools import tool
from app.tools.question_constants import (
    PROXY_ASK,
    PROXY_LIST,
    PROXY_RESOLVE,
    QUESTION_ASK_TOOL_NAME,
    QUESTION_BODY_INVALID,
    QUESTION_ELIGIBLE_KEY,
    QUESTION_LIST_TOOL_NAME,
    QUESTION_NOT_PERMITTED,
    QUESTION_OPTIONS_MAX,
    QUESTION_RESOLVE_TOOL_NAME,
    QUESTION_SUBAGENT_FORBIDDEN,
    QUESTION_TEXT_MAX_CHARS,
    STATUS_OPEN,
)
from app.tools.question_gateway import error_json, run_call
from app.tools.question_scope import is_subagent_run

#: `question_list` 回执里列表所在的字段。
LIST_FIELD = "questions"


def _metadata(config: RunnableConfig | None) -> dict[str, Any]:
    metadata = (config or {}).get("metadata") if isinstance(config, dict) else None
    return metadata if isinstance(metadata, dict) else {}


def _gate(config: RunnableConfig | None) -> str | None:
    """执行层守门：子代理与不在适用范围的对话拒绝；放行时为 None。"""
    if is_subagent_run({}, config):
        return error_json(QUESTION_SUBAGENT_FORBIDDEN, "only the main conversation can use the Pending decisions table")
    if not _metadata(config).get(QUESTION_ELIGIBLE_KEY):
        return error_json(QUESTION_NOT_PERMITTED, "this conversation has no Pending decisions table")
    return None


def _too_long(field: str, text: str) -> str | None:
    if len(text) > QUESTION_TEXT_MAX_CHARS:
        return error_json(QUESTION_BODY_INVALID, f"{field} exceeds {QUESTION_TEXT_MAX_CHARS} characters")
    return None


def _clean_options(options: list[str] | None) -> tuple[list[str], str | None]:
    cleaned: list[str] = []
    if options and len(options) > QUESTION_OPTIONS_MAX:
        return [], error_json(QUESTION_BODY_INVALID, f"at most {QUESTION_OPTIONS_MAX} options are allowed")
    for raw in options or []:
        option = str(raw).strip()
        if not option:
            return [], error_json(QUESTION_BODY_INVALID, "options cannot be empty")
        if error := _too_long("option", option):
            return [], error
        if option in cleaned:
            return [], error_json(QUESTION_BODY_INVALID, "options must be distinct")
        cleaned.append(option)
    return cleaned, None


@tool(QUESTION_ASK_TOOL_NAME)
async def question_ask(
    title: str,
    body: str,
    options: list[str] | None = None,
    config: RunnableConfig = None,  # type: ignore[assignment]
) -> str:
    """Record a question for the user in the Pending decisions table and show it as a question card.

    Returns immediately with the question's id and number (call it Q-<no>); it does not wait for the
    answer. The user's answer comes back later as a new message that quotes Q-<no>.

    Args:
        title: One-sentence question. Required.
        body: Background, trade-offs and your recommendation. May be empty.
        options: Optional candidate answers (at most 8, distinct, non-empty). The user may also
            answer in free text.

    Returns:
        JSON. Success: {"ok": true, "id", "no", "master_thread_id"}. Failure:
        {"ok": false, "error": {"code", "message"}}; QUESTION_BODY_INVALID means fix the arguments,
        QUESTION_PENDING_LIMIT means resolve or wait for existing questions first.
    """
    if blocked := _gate(config):
        return blocked
    clean_title = title.strip()
    if not clean_title:
        return error_json(QUESTION_BODY_INVALID, "title is required")
    if error := _too_long("title", clean_title) or _too_long("body", body):
        return error
    clean_options, error = _clean_options(options)
    if error:
        return error
    payload: dict[str, Any] = {"title": clean_title, "body": body}
    if clean_options:
        payload["options"] = clean_options
    return await run_call(PROXY_ASK, payload, with_turn=True)


@tool(QUESTION_LIST_TOOL_NAME)
async def question_list(
    status: Literal["open", "answered", "delivered", "all"] = STATUS_OPEN,
    config: RunnableConfig = None,  # type: ignore[assignment]
) -> str:
    """List questions in this conversation's Pending decisions table (read-only).

    Args:
        status: "open" (waiting for an answer, default), "answered" (answered, not yet delivered),
            "delivered", or "all".

    Returns:
        JSON {"ok": true, "questions": [{id, no, title, status, source_thread_id, source_title,
        answer}]}; answer is a truncated summary. Failure: {"ok": false, "error": {"code", "message"}}.
    """
    if blocked := _gate(config):
        return blocked
    return await run_call(PROXY_LIST, {"status": status}, list_field=LIST_FIELD)


@tool(QUESTION_RESOLVE_TOOL_NAME)
async def question_resolve(
    id: str,  # noqa: A002 -- 参数名是工具协议的一部分
    reason: str,
    config: RunnableConfig = None,  # type: ignore[assignment]
) -> str:
    """Close a question this conversation asked that is no longer needed (it is marked void).

    Only questions asked by this conversation and not yet delivered can be closed.

    Args:
        id: The question id returned by question_ask or question_list.
        reason: Why it is no longer needed. Required.

    Returns:
        JSON {"ok": true, ...} or {"ok": false, "error": {"code", "message"}};
        QUESTION_STATE_CONFLICT means it was already answered, delivered or closed.
    """
    if blocked := _gate(config):
        return blocked
    question_id, clean_reason = id.strip(), reason.strip()
    if not question_id:
        return error_json(QUESTION_BODY_INVALID, "id is required")
    if not clean_reason:
        return error_json(QUESTION_BODY_INVALID, "reason is required")
    if error := _too_long("reason", clean_reason):
        return error
    return await run_call(PROXY_RESOLVE, {"id": question_id, "reason": clean_reason})


ALL_QUESTION_TOOLS = [question_ask, question_list, question_resolve]
