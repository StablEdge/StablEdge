"""角色经验（宿主 ``team.db``）：派活时附上相关的几条；验收通过后把成员交付时写的心得记下来。

成员交付时的心得先按卡片留在这里，负责人验收通过（或用户直接 @ 的活打了勾）才去记。
记之前找这个角色相近的旧经验：一条都没有就直接新增；有的话用这个成员的模型判断一次，
同一件事就合并（宿主那边验证次数加一），已经覆盖就跳过，不一样就新增。判断失败时按新增处理。
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections import OrderedDict
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from app.agent.team.constants import (
    EXPERIENCE_ATTACH_LIMIT,
    EXPERIENCE_CANDIDATE_LIMIT,
    EXPERIENCE_DECIDE_TIMEOUT_SECONDS,
    EXPERIENCE_PENDING_MAX,
    ROLE_EXPERIENCE_ROUTE,
)
from app.config import config
from app.llm.proxy.context import REQUEST_PURPOSE_SUBAGENT, isolated_llm_child_context
from app.primitives.messages import HumanMessage, SystemMessage
from app.security_proxy.compat import loopback_client

logger = logging.getLogger(__name__)

_DECIDE_PROMPT = (
    "你在整理一个团队角色的工作经验。下面是他这次验收通过的任务里写下的新心得，以及他已有的几条相近经验。"
    "判断新心得和已有经验的关系，只输出一个 JSON 对象，不要别的文字：\n"
    '- 和某条说的是同一件事：{"decision": "merge", "id": "那条的 id", "title": "合并后的标题", '
    '"body": "合并后的正文，保留双方的具体信息", "keywords": ["..."]}\n'
    '- 某条已经完全覆盖了新心得：{"decision": "skip", "id": "那条的 id"}\n'
    '- 是新的一件事：{"decision": "new"}'
)


@dataclass(frozen=True)
class PendingLesson:
    role_id: str
    model_key: str
    title: str
    detail: str
    keywords: list[str]


_pending: OrderedDict[tuple[str, str], PendingLesson] = OrderedDict()


def remember_lesson(thread_id: str, task_id: str, role_id: str, model_key: str, lesson: Mapping[str, Any]) -> None:
    """成员交付时写了心得，等这张卡片验收通过再记；同一张卡片再交一次以最后那次为准。"""
    key = (thread_id, task_id)
    _pending.pop(key, None)
    _pending[key] = PendingLesson(
        role_id=role_id,
        model_key=model_key,
        title=str(lesson.get("title") or ""),
        detail=str(lesson.get("detail") or ""),
        keywords=list(lesson.get("keywords") or []),
    )
    while len(_pending) > EXPERIENCE_PENDING_MAX:
        _pending.popitem(last=False)


def take_lesson(thread_id: str, task_id: str) -> PendingLesson | None:
    return _pending.pop((thread_id, task_id), None)


class RoleExperienceError(RuntimeError):
    pass


async def call_role_experience(thread_id: str, role_id: str, payload: Mapping[str, Any]) -> dict[str, Any]:
    body = {"thread_id": thread_id, "role_id": role_id, **payload}
    async with loopback_client() as client:
        resp = await client.post(
            f"{config.rust_security_url.rstrip('/')}{ROLE_EXPERIENCE_ROUTE}", json=body, timeout=15.0
        )
    if resp.is_error:
        raise RoleExperienceError(resp.text.strip() or f"HTTP {resp.status_code}")
    data = resp.json()
    return dict(data) if isinstance(data, dict) else {}


def _entry_line(entry: Mapping[str, Any]) -> str:
    body = str(entry.get("body") or "").strip()
    return f"- {entry.get('title')}：{body}" if body else f"- {entry.get('title')}"


async def experience_note(thread_id: str, role_id: str, task: str) -> str:
    """派活时附在任务前面的相关经验，并记一次「用过」；没有或取不到时为空。"""
    try:
        data = await call_role_experience(
            thread_id,
            role_id,
            {"action": "related", "text": task, "limit": EXPERIENCE_ATTACH_LIMIT, "mark_used": True},
        )
    except Exception as error:
        logger.warning("role experience lookup failed: %s", type(error).__name__)
        return ""
    entries = list(data.get("entries") or [])
    if not entries:
        return ""
    lines = "\n".join(_entry_line(entry) for entry in entries)
    return f"## 你以前做类似任务的经验\n{lines}\n（只作参考，以这次的要求为准。）"


def _parse_decision(text: str) -> dict[str, Any] | None:
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        value = json.loads(text[start : end + 1])
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


async def _decide(engine: Any, lesson: PendingLesson, candidates: list[Mapping[str, Any]]) -> dict[str, Any] | None:
    existing = [
        {"id": c.get("id"), "title": c.get("title"), "body": c.get("body"), "keywords": c.get("keywords")}
        for c in candidates
    ]
    fresh = {"title": lesson.title, "body": lesson.detail, "keywords": lesson.keywords}
    content = json.dumps({"new": fresh, "existing": existing}, ensure_ascii=False)
    with isolated_llm_child_context(
        kind="subagent", worker_id=f"experience:{lesson.role_id}", purpose=REQUEST_PURPOSE_SUBAGENT
    ):
        llm = await engine.get_model(lesson.model_key)
        async with asyncio.timeout(EXPERIENCE_DECIDE_TIMEOUT_SECONDS):
            response = await llm.ainvoke([SystemMessage(content=_DECIDE_PROMPT), HumanMessage(content=content)])
    raw = response.content if isinstance(response.content, str) else str(response.content)
    return _parse_decision(raw)


async def record_experience(engine: Any, thread_id: str, lesson: PendingLesson) -> str:
    """记下一条心得，返回做了什么：``added`` / ``merged`` / ``skipped``。"""
    role = lesson.role_id
    probe = " ".join([lesson.title, lesson.detail, *lesson.keywords])
    related = await call_role_experience(
        thread_id, role, {"action": "related", "text": probe, "limit": EXPERIENCE_CANDIDATE_LIMIT}
    )
    candidates = list(related.get("entries") or [])
    decision: dict[str, Any] | None = None
    if candidates:
        try:
            decision = await _decide(engine, lesson, candidates)
        except Exception as error:
            logger.warning("experience decision failed: %s", type(error).__name__)
    known = {str(c.get("id")) for c in candidates}
    kind = str((decision or {}).get("decision") or "")
    target = str((decision or {}).get("id") or "")
    if kind == "skip" and target in known:
        return "skipped"
    if kind == "merge" and target in known and str(decision.get("title") or "").strip():
        await call_role_experience(
            thread_id,
            role,
            {
                "action": "merge",
                "experience_id": target,
                "title": str(decision.get("title")),
                "body": str(decision.get("body") or ""),
                "keywords": [str(k) for k in decision.get("keywords") or [] if str(k).strip()] or lesson.keywords,
            },
        )
        return "merged"
    await call_role_experience(
        thread_id,
        role,
        {"action": "add", "title": lesson.title, "body": lesson.detail, "keywords": lesson.keywords},
    )
    return "added"


async def settle_experience(engine: Any, thread_id: str, task_id: str) -> str:
    """卡片验收通过：有心得就记下来。失败只记日志，不影响验收本身。"""
    lesson = take_lesson(thread_id, task_id)
    if lesson is None:
        return ""
    try:
        return await record_experience(engine, thread_id, lesson)
    except Exception as error:
        logger.warning("record experience failed: %s", type(error).__name__)
        return ""
