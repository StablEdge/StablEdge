"""ask_user 提问卡镜像进待确定表（提问归属方案 §8.1，边界 (i)）。

适用待确定表的主 Agent 弹 ask_user 卡时，以 `via_card_id` 记一条问题（宿主记为 agent_card，
同一张卡重复记返回已有记录，超限返回 `recorded: false` 卡片照常弹）；卡上作答后调
`question_card_answered` 把记录标为已送达，网关失败时在后台补写几次（前端
`thread_question_card_settled` 也会回写，宿主只认第一次）。卡片超时什么也不做：记录留在表里仍为
待答。等待被取消（用户中止本轮，Q-70）时卡片已无从作答：用 `question_resolve` 作废已写的记录
（原因 `card_interrupted`），再把取消照常抛出。
三步都只入 `card_mirror_queue` 的队列（O3 异步化）：弹卡不等记表，队列按先后顺序发送，所以回写与
作废总在记表之后。镜像是旁路：写表失败、超时、网关缺方法都只记日志，绝不影响 ask_user 本身。
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable, Mapping
from typing import Any

from app.primitives.config import RunnableConfig
from app.tools import card_mirror_queue
from app.tools.question_constants import (
    QUESTION_ELIGIBLE_KEY,
    QUESTION_OPTIONS_MAX,
    QUESTION_TEXT_MAX_CHARS,
)
from app.tools.question_scope import question_tools_enabled

logger = logging.getLogger(__name__)

#: 不走本镜像的卡片类型：凭据卡只换回「已存 / 拒绝」，不是要用户拍板的问题（它们由
#: `card_mirror` 记成只读镜像）。
_SKIPPED_INPUT_KINDS = frozenset({"credential", "secret_env"})


def mirror_enabled(config: RunnableConfig | None, questions: list[dict[str, Any]]) -> bool:
    """本轮是适用待确定表的主 Agent，且卡上没有凭据类问题。"""
    metadata: Mapping[str, Any] = (config or {}).get("metadata") or {}
    if not question_tools_enabled({QUESTION_ELIGIBLE_KEY: metadata.get(QUESTION_ELIGIBLE_KEY)}, config):
        return False
    return bool(questions) and not any(str(q.get("input_kind") or "") in _SKIPPED_INPUT_KINDS for q in questions)


def _clip(text: str) -> str:
    return text.strip()[:QUESTION_TEXT_MAX_CHARS]


def _labels(question: Mapping[str, Any]) -> list[str]:
    labels = [_clip(str(o.get("label") or "")) for o in question.get("options") or [] if isinstance(o, Mapping)]
    return list(dict.fromkeys(label for label in labels if label))[:QUESTION_OPTIONS_MAX]


def card_payload(card_id: str, questions: list[dict[str, Any]]) -> dict[str, Any]:
    """一张卡记一条：首题作标题；多题时正文逐题列出，单题时带上选项。"""
    first = questions[0]
    payload: dict[str, Any] = {"title": _clip(str(first.get("question") or "")), "via_card_id": card_id}
    if len(questions) == 1:
        if labels := _labels(first):
            payload["options"] = labels
    else:
        payload["body"] = _clip("\n".join(f"- {q.get('question') or ''}" for q in questions))
    return payload


def answer_payload(card_id: str, answer: str, questions: list[dict[str, Any]]) -> dict[str, Any]:
    """卡上的回答写成可读文本；单题单选时另带 `answer_option`。"""
    payload: dict[str, Any] = {"via_card_id": card_id}
    try:
        answers = json.loads(answer).get("answers")
    except (TypeError, ValueError, AttributeError):
        answers = None
    if not isinstance(answers, list):
        payload["answer_text"] = _clip(answer)
        return payload
    specs = {str(q.get("id")): str(q.get("question") or "") for q in questions}
    lines: list[str] = []
    for item in answers:
        if not isinstance(item, Mapping):
            continue
        parts = [str(v) for v in item.get("selected") or [] if str(v).strip()]
        if free := str(item.get("free_text") or "").strip():
            parts.append(free)
        label = specs.get(str(item.get("question_id") or ""), "")
        lines.append(f"{label}: {'; '.join(parts)}" if len(questions) > 1 else "; ".join(parts))
        if len(questions) == 1 and len(item.get("selected") or []) == 1 and not free:
            payload["answer_option"] = str(item["selected"][0])
    payload["answer_text"] = _clip("\n".join(lines))
    return payload


def mirror_ask(card_id: str, questions: list[dict[str, Any]], config: RunnableConfig | None) -> bool:
    """弹卡时记表（只入队）；返回本张卡是否在镜像范围（作答 / 中止时据此回写）。"""
    if not mirror_enabled(config, questions):
        return False
    who = card_mirror_queue.snapshot_identity(with_turn=True)
    if who is not None:
        card_mirror_queue.enqueue_ask(card_id, {**card_payload(card_id, questions), **who})
    return True


def mirror_answered(card_id: str, answer: str | None, questions: list[dict[str, Any]], *, mirrored: bool) -> None:
    """卡上作答后回写（只入队）；未镜像或超时（`answer is None`）什么也不做，记录留在表里待答。"""
    if not mirrored or answer is None:
        return
    who = card_mirror_queue.snapshot_identity(with_turn=False)
    if who is not None:
        card_mirror_queue.enqueue_answered(card_id, {**answer_payload(card_id, answer, questions), **who})


def mirror_interrupted(card_id: str) -> None:
    """提问卡随本轮中止（只入队，取消路径上不 await）：队列在记表之后按卡片 id 作废已写的记录。"""
    who = card_mirror_queue.snapshot_identity(with_turn=False)
    if who is not None:
        card_mirror_queue.enqueue_interrupted(card_id, who)


async def ask_with_mirror(
    card_id: str,
    questions: list[dict[str, Any]],
    config: RunnableConfig | None,
    wait: Callable[[], Awaitable[str | None]],
) -> str | None:
    """镜像包住一次提问卡等待：弹卡时记表、作答后回写；等待被取消时作废已写的记录再原样抛出。"""
    mirrored = mirror_ask(card_id, questions, config)
    try:
        answer = await wait()
    except asyncio.CancelledError:
        if mirrored:
            mirror_interrupted(card_id)
        raise
    mirror_answered(card_id, answer, questions, mirrored=mirrored)
    return answer
