"""Structured question tool — lets the agent ask the user multiple-choice questions.

The agent calls ``ask_user`` with a question and a list of options.  The tool
dispatches an ``ask_user_question`` SSE event and blocks (via asyncio.Event)
until the frontend POSTs the user's answer back.
"""

from __future__ import annotations

import json
import logging
from typing import Any
from uuid import uuid4

from typing_extensions import NotRequired, TypedDict  # noqa: UP035 -- Pydantic requires this on Python 3.11

from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.names import CUSTOM_EVENT_ASK_USER_QUESTION
from app.agent.services.card_timeouts import (
    CARD_CATEGORY_ASK_USER,
    finish_deadline,
    start_deadline,
    wait_answered,
)
from app.agent.services.unattended_policy import ASK_USER_UNATTENDED_ANSWER, current_unattended
from app.primitives.config import RunnableConfig
from app.primitives.tools import tool
from app.runtime.context import current_thread_id
from app.tools import ack_unsupported, card_mirror
from app.tools.ask_user_pending import PENDING as _pending
from app.tools.ask_user_pending import PendingQuestion as _PendingQuestion
from app.tools.ask_user_pending import pending_questions as pending_questions
from app.tools.question_mirror import ask_with_mirror

logger = logging.getLogger(__name__)

ANSWER_TIMEOUT_SECONDS = 120


class AskUserOption(TypedDict):
    """One selectable answer exposed in the tool schema."""

    label: str
    description: NotRequired[str]


class AskUserQuestion(TypedDict):
    """One question; ``allow_multiple`` switches radio choices to checkboxes."""

    id: str
    question: str
    options: NotRequired[list[AskUserOption]]
    allow_multiple: NotRequired[bool]


INPUT_KIND_TEXT = "text"
INPUT_KIND_CREDENTIAL = "credential"
"""``input_kind="credential"``: the card renders username + password fields and
writes them straight into the host password vault (owner=agent). Only a
non-secret acknowledgement (``credential_saved`` / ``credential_declined`` and the
username) travels back to the agent — the password never reaches the model."""

CREDENTIAL_SAVED = "credential_saved"
CREDENTIAL_DECLINED = "credential_declined"

INPUT_KIND_SECRET_ENV = "secret_env"
INPUT_KIND_SECRET_ENV_DELETE = "secret_env_delete"
INPUT_KIND_SECRET_ENV_TOKEN_GRANT = "secret_env_token_grant"
"""``secret_env`` 工具的录入 / 删除确认卡：值由卡片直接写进本机钥匙串，回到 agent 的
只有下面的确认标记。"""

SECRET_ENV_SAVED = "secret_env_saved"
SECRET_ENV_DELETED = "secret_env_deleted"
SECRET_ENV_DECLINED = "secret_env_declined"
SECRET_ENV_GRANTED = "secret_env_granted"
"""代码托管令牌注入授权卡（方案 §13.3）：卡片在用户确认后经宿主命令记录授权，只回确认标记。"""

_ACK_ONLY_MARKERS: dict[str, frozenset[str]] = {
    INPUT_KIND_CREDENTIAL: frozenset({CREDENTIAL_SAVED, CREDENTIAL_DECLINED}),
    INPUT_KIND_SECRET_ENV: frozenset({SECRET_ENV_SAVED, SECRET_ENV_DECLINED}),
    INPUT_KIND_SECRET_ENV_DELETE: frozenset({SECRET_ENV_DELETED, SECRET_ENV_DECLINED}),
    INPUT_KIND_SECRET_ENV_TOKEN_GRANT: frozenset({SECRET_ENV_GRANTED, SECRET_ENV_DECLINED}),
}
"""只接受确认标记作答的卡片种类：拒绝任何自由文本，防止密钥被误填进回流模型的字段。"""


def submit_answer(question_id: str, answer: str) -> bool:
    """Called by the HTTP handler when the user submits an answer.

    Returns False if *question_id* is unknown (already timed-out or invalid).
    """
    entry = _pending.get(question_id)
    if entry is None:
        logger.warning("submit_answer: unknown question_id %s", question_id)
        return False
    if not _has_substantive_answer(answer, entry.questions):
        logger.warning("submit_answer: empty answer for question_id %s", question_id)
        return False
    entry.answer = answer
    entry.event.set()
    return True


# ---------------------------------------------------------------------------
# Tool definition
# ---------------------------------------------------------------------------


def _clean_options(options: list[dict[str, Any]] | None) -> list[dict[str, str]]:
    clean_options: list[dict[str, str]] = []
    for opt in options or []:
        if not isinstance(opt, dict):
            continue
        label = str(opt.get("label") or "").strip()
        if not label:
            continue
        entry: dict[str, str] = {"label": label}
        desc = str(opt.get("description") or "").strip()
        if desc:
            entry["description"] = desc
        clean_options.append(entry)
    return clean_options


def _normalize_questions(
    *,
    question: str,
    options: list[dict[str, Any]] | None,
    allow_multiple: bool,
    questions: list[dict[str, Any]] | None,
) -> list[dict[str, Any]]:
    legacy = {"id": "q1", "question": question, "options": options or [], "allow_multiple": allow_multiple}
    source = questions if questions else [legacy]
    normalized: list[dict[str, Any]] = []
    used_ids: set[str] = set()
    for index, item in enumerate(source, start=1):
        if not isinstance(item, dict):
            continue
        prompt = str(item.get("question") or item.get("prompt") or "").strip()
        if not prompt:
            continue
        proposed_id = str(item.get("id") or item.get("question_id") or f"q{index}").strip()
        item_id = proposed_id if proposed_id and proposed_id not in used_ids else f"q{index}"
        used_ids.add(item_id)
        normalized.append(
            {
                "id": item_id,
                "question": prompt,
                "options": _clean_options(item.get("options")),
                "allow_multiple": bool(item.get("allow_multiple", False)),
            }
        )
    return normalized


def _credential_question(question: str, domain: str) -> list[dict[str, Any]]:
    """Single credential question. ``options`` stay empty: the card renders its own
    username / password inputs; the reply is the non-secret ack in ``selected``."""
    clean_domain = domain.strip().lower().split("://", 1)[-1].split("/", 1)[0].rsplit("@", 1)[-1].strip(".")
    prompt = question.strip() or f"请提供 {clean_domain} 的账号密码（仅存入本机保管箱，不会发给模型）"
    return [
        {
            "id": "credential",
            "question": prompt,
            "options": [],
            "allow_multiple": False,
            "input_kind": INPUT_KIND_CREDENTIAL,
            "domain": clean_domain,
        }
    ]


def _is_credential(item: dict[str, Any]) -> bool:
    return item.get("input_kind") == INPUT_KIND_CREDENTIAL


def _has_substantive_answer(answer: str, questions: list[dict[str, Any]]) -> bool:
    value = answer.strip()
    if not value:
        return False
    try:
        payload = json.loads(value)
    except (TypeError, ValueError):
        return True
    answers = payload.get("answers") if isinstance(payload, dict) else None
    if not isinstance(answers, list):
        return False
    by_id = {str(item["id"]): item for item in questions}
    answered_ids: set[str] = set()
    for item in answers:
        if not isinstance(item, dict):
            continue
        item_id = str(item.get("question_id") or "")
        spec = by_id.get(item_id)
        if spec is None:
            continue
        selected = item.get("selected")
        free_text = str(item.get("free_text") or "").strip()
        markers = ack_unsupported.accepting(_ACK_ONLY_MARKERS.get(str(spec.get("input_kind") or "")))
        if markers is not None:
            if isinstance(selected, list) and any(str(v) in markers for v in selected):
                answered_ids.add(item_id)
            continue
        has_selection = isinstance(selected, list) and any(str(value).strip() for value in selected)
        if has_selection or free_text:
            answered_ids.add(item_id)
    return answered_ids == set(by_id)


def _format_credential_answer(item: dict[str, Any], spec: dict[str, Any]) -> dict[str, Any]:
    selected = [str(v) for v in item.get("selected") or []]
    username = str(item.get("free_text") or "").strip()
    domain = str(spec.get("domain") or "")
    if CREDENTIAL_SAVED in selected:
        summary = (
            f"用户已把 {domain} 的账号 {username or '(未提供用户名)'} 存入保管箱（owner=agent，"
            f'密码未经过你）。现在可以调用 browser(action="login", domain="{domain}")。'
        )
        status = CREDENTIAL_SAVED
    else:
        summary = f"用户拒绝提供 {domain} 的账号密码。不要再次索取，改用其它方式完成任务或向用户说明限制。"
        status = CREDENTIAL_DECLINED
    return {
        "question_id": str(item.get("question_id") or ""),
        "question": str(spec.get("question") or ""),
        "selected": [status],
        "free_text": summary,
        "domain": domain,
        "username": username if status == CREDENTIAL_SAVED else "",
    }


def _format_answer_for_agent(answer: str, questions: list[dict[str, Any]]) -> str:
    try:
        payload = json.loads(answer)
    except (TypeError, ValueError):
        return answer
    if not isinstance(payload, dict) or not isinstance(payload.get("answers"), list):
        return answer
    specs = {str(item["id"]): item for item in questions}
    enriched = []
    for item in payload["answers"]:
        if not isinstance(item, dict):
            continue
        item_id = str(item.get("question_id") or "")
        spec = specs.get(item_id)
        if spec is not None and _is_credential(spec):
            enriched.append(_format_credential_answer(item, spec))
            continue
        enriched.append(
            {
                "question_id": item_id,
                "question": str(spec["question"]) if spec else "",
                "selected": [str(value) for value in item.get("selected") or []],
                "free_text": str(item.get("free_text") or ""),
            }
        )
    return json.dumps({"answers": enriched}, ensure_ascii=False, separators=(",", ":"))


@tool
async def ask_user(
    question: str = "",
    options: list[AskUserOption] | None = None,
    allow_multiple: bool = False,
    questions: list[AskUserQuestion] | None = None,
    input_kind: str = INPUT_KIND_TEXT,
    domain: str = "",
    config: RunnableConfig = None,  # type: ignore[assignment]
) -> str:
    """Ask one or more questions and wait for one submitted form.

    Args:
        question: Legacy single-question text.
        options: A list of option dicts, each with "label" (required) and
            "description" (optional).
        allow_multiple: Legacy single-question multiple selection flag.
        questions: Preferred multi-question form. Each item has id, question,
            options, and allow_multiple. Every question also gets a free-text
            input automatically; users may answer with text without selecting.
        input_kind: "text" (default) or "credential". With "credential" the card
            shows username + password fields for ``domain``; the user's password
            is written directly into the local vault (owner=agent) and NEVER
            returned to you — you only get whether it was saved and the
            username. Use it when browser(action="login") reports
            needs_credentials. ``questions`` is ignored in this mode.
        domain: Required with input_kind="credential": the site host, e.g.
            "example.com".

    Returns:
        Structured JSON containing each question, selected labels, and free text.
    """
    # 无人值守短路（设计 §9.2）：无人可问，立即返回默认应答，不 dispatch SSE、不等 120s。
    if current_unattended.get():
        logger.info("ask_user short-circuited (unattended mode)")
        return ASK_USER_UNATTENDED_ANSWER

    question_id = uuid4().hex
    if input_kind == INPUT_KIND_CREDENTIAL:
        if not domain.strip():
            return 'input_kind="credential" 需要同时提供 domain（例如 "example.com"）。'
        clean_questions = _credential_question(question, domain)
    else:
        clean_questions = _normalize_questions(
            question=question,
            options=options,
            allow_multiple=allow_multiple,
            questions=questions,
        )
    if not clean_questions:
        return "No valid questions provided."
    # 待确定表镜像（提问归属方案 §8.1）：旁路写表，失败只记日志；卡 id 即 via_card_id；本轮中止时作废记录。
    answer = await ask_with_mirror(
        question_id, clean_questions, config, lambda: dispatch_and_wait(question_id, clean_questions)
    )
    if answer is None:
        return (
            "用户未在规定时间内回答，请继续执行默认方案。"
            "注意：默认方案必须维持现状——保存路径、输出目录等已有设定一律保持不变，"
            "产物继续用相对路径写入当前默认工作目录，禁止自行更换保存位置。"
        )
    return ack_unsupported.notice(answer, clean_questions) or _format_answer_for_agent(answer, clean_questions)


async def dispatch_and_wait(
    question_id: str,
    clean_questions: list[dict[str, Any]],
    timeout_category: str = CARD_CATEGORY_ASK_USER,
) -> str | None:
    """发出 ``ask_user_question`` 卡片并等待回答；超时返回 ``None``。

    ``timeout_category`` 决定这张卡片受哪个"不限时"开关控制（见 `card_timeouts`）。
    """
    pending = _PendingQuestion(questions=clean_questions, thread_id=current_thread_id.get() or "")
    _pending[question_id] = pending
    first = clean_questions[0]
    deadline = start_deadline(timeout_category, ANSWER_TIMEOUT_SECONDS)
    # 凭据 / 密钥 / 登录态 / 转发卡的待决面板只读镜像（普通提问卡拿到空句柄）：只入队，失败只记日志。
    mirror = card_mirror.open_card(question_id, clean_questions)
    try:
        await dispatch(
            CUSTOM_EVENT_ASK_USER_QUESTION,
            {
                "question_id": question_id,
                "questions": clean_questions,
                # Legacy fields keep old clients functional for a one-question form.
                "question": first["question"],
                "options": first["options"],
                "allow_multiple": first["allow_multiple"],
                "input_kind": first.get("input_kind", INPUT_KIND_TEXT),
                "domain": first.get("domain", ""),
                "timeout_seconds": deadline.timeout_seconds,
                "timeout_category": timeout_category,
            },
            strict=True,
        )
        logger.info("Waiting for user answer (question_id=%s)", question_id)
        answered = await wait_answered(pending.event, deadline)
    except BaseException as error:
        mirror.abort(error)
        raise
    finally:
        _pending.pop(question_id, None)
        finish_deadline(deadline)
    if not answered:
        logger.warning("Question timed out (question_id=%s)", question_id)
        return mirror.settle(None)
    return mirror.settle(pending.answer)


ALL_ASK_USER_TOOLS = [ask_user]
