"""成员之间的提问：``ask_colleague`` 问团队里的另一位成员，``reply_colleague`` 回答同事的提问。

同事正忙时问题放进他的收件箱，他下一次工具调用返回时看到，用 ``reply_colleague`` 回答，提问的人最多等
``CONSULT_WAIT_SECONDS``；同事空闲时用他自己的实例跑一小段只回答这个问题（见 ``colleague_run``），不开卡片。
问答记在提问人的卡片过程里，并作为不唤醒负责人的事件跟着下一次 ``team_wait`` 交回，进群聊记录。
负责人没有这两个工具，回答问题的那一小段也没有。
"""

from __future__ import annotations

import asyncio
import json
import logging
import uuid
from collections.abc import Awaitable, Callable
from typing import Any

from pydantic import BaseModel, Field

from app.agent.team.constants import (
    ASK_COLLEAGUE_TOOL_NAME,
    CONSULT_MAX_PER_CARD,
    CONSULT_WAIT_SECONDS,
    EVENT_CONSULT,
    REPLY_COLLEAGUE_TOOL_NAME,
    TASK_SUMMARY_CHARS,
)
from app.agent.team.policy import find_member
from app.agent.team.task_client import record_quietly
from app.agent.team.team_runs import Consult, MemberJob, TeamRun, find_run
from app.primitives.tools import BaseTool, StructuredTool

logger = logging.getLogger(__name__)

#: 同事空闲时的回答方式：(这一轮, 同事, 问题, 提问人的名字) → 回答。
AnswerIdle = Callable[[TeamRun, dict[str, Any], str, str], Awaitable[str]]

_ASK_DESCRIPTION = (
    "问团队里的另一位成员一个问题（他的专业意见、他负责的那部分），等他回答再继续。"
    "member 填同事 id（见系统提示里的同事名单），question 写清楚要他回答什么。"
    f"每张卡片最多问 {CONSULT_MAX_PER_CARD} 次；能自己查到的不要问，方向拿不准的问负责人。"
)
_REPLY_DESCRIPTION = "回答同事的提问：question_id 填「同事提问」里方括号中的编号，answer 简短直接。"
_TIMEOUT_NOTE = "他 {minutes} 分钟内没有回复。先按你的判断继续，或用 ask_lead 问负责人。"
_BUSY_ANSWERING = "{name}正在回答别人的问题，稍后再问，或先按你的判断继续。"
_NO_ANSWER = "{name}没给出回答，先按你的判断继续。"


class _AskInput(BaseModel):
    member: str = Field(default="", description="同事 id")
    question: str = Field(default="", description="要他回答的问题")


class _ReplyInput(BaseModel):
    question_id: str = Field(default="", description="同事提问的编号")
    answer: str = Field(default="", description="你的回答")


def _error(code: str, message: str) -> str:
    return json.dumps({"error": {"code": code, "message": message}}, ensure_ascii=False)


def _waits_on(run: TeamRun, start: str, target: str) -> bool:
    """从 ``start`` 顺着「正在等谁回答」走下去会不会走到 ``target``。"""
    seen: set[str] = set()
    current = start
    while current and current not in seen:
        if current == target:
            return True
        seen.add(current)
        job = run.jobs.get(current)
        current = job.waiting_on if job else ""
    return False


async def _ask_busy(busy: MemberJob, job: MemberJob, question: str) -> str | None:
    """放进正忙的同事的收件箱等他回答；超时抛 TimeoutError，他没回答就结束了手上的活时返回 None。"""
    consult = Consult(id=uuid.uuid4().hex[:8], asker_id=job.member_id, asker_name=job.name, question=question)
    busy.questions.append(consult)
    try:
        return await asyncio.wait_for(asyncio.shield(consult.answer), CONSULT_WAIT_SECONDS)
    finally:
        if consult in busy.questions:
            busy.questions.remove(consult)


async def _answer(
    run: TeamRun, job: MemberJob, target: dict[str, Any], question: str, answer_idle: AnswerIdle
) -> tuple[str, str]:
    """返回 (回答, 没拿到回答时给提问人的说明)。同事交付时还没回答的，改为趁他空闲直接问一次。"""
    target_id, name = str(target["id"]), str(target.get("name") or target["id"])
    job.waiting_on = target_id
    try:
        for _ in range(2):
            busy = run.jobs.get(target_id)
            if busy is None:
                answer = await answer_idle(run, target, question, job.name)
                return answer, "" if answer else _NO_ANSWER.format(name=name)
            if busy.answering:
                return "", _BUSY_ANSWERING.format(name=name)
            try:
                answer = await _ask_busy(busy, job, question)
            except TimeoutError:
                return "", _TIMEOUT_NOTE.format(minutes=CONSULT_WAIT_SECONDS // 60)
            if answer:
                return str(answer), ""
        return "", _NO_ANSWER.format(name=name)
    except Exception as error:
        logger.warning("Consulting %s failed: %s", target_id, error)
        return "", f"没能问到{name}：{error}"
    finally:
        job.waiting_on = ""


def colleague_tools(
    team: dict[str, Any], spec: dict[str, Any], job: MemberJob, thread_id: str, answer_idle: AnswerIdle
) -> list[BaseTool]:
    """成员干活时多出的两个工具；团队里只有他一个成员时只留回答（用不上，但保持工具面稳定）。"""
    others = [m for m in team.get("members") or [] if m.get("id") != spec.get("id")]

    async def _ask(member: str = "", question: str = "") -> str:
        run = find_run(thread_id)
        target = find_member(team, member)
        question = question.strip()[:TASK_SUMMARY_CHARS]
        if run is None:
            return _error("team_required", "ask_colleague 只在办公室对话里可用")
        if target is None or target.get("id") == spec.get("id"):
            names = "、".join(f"{m.get('name')}（{m.get('id')}）" for m in others) or "没有别的同事"
            return _error("colleague_not_found", f"没有同事 {member}；可以问：{names}")
        if not question:
            return _error("question_required", "问题不能为空")
        if job.consults >= CONSULT_MAX_PER_CARD:
            return _error(
                "consult_limit",
                f"这张卡片已经问过 {CONSULT_MAX_PER_CARD} 次同事，剩下的自己判断，或用 ask_lead 问负责人",
            )
        target_id, name = str(target["id"]), str(target.get("name") or target["id"])
        busy = run.jobs.get(target_id)
        if busy is not None and _waits_on(run, busy.waiting_on, job.member_id):
            return _error("consult_deadlock", f"{name}正在等你回答，先回答他的问题")
        job.consults += 1
        await record_quietly(thread_id, "progress", task_id=job.task_id, kind="consult", text=question, peer=target_id)
        answer, note = await _answer(run, job, target, question, answer_idle)
        # 没拿到回答时记空文字：界面据此显示「没等到回答」，不把给提问人的说明当成同事的话。
        await record_quietly(
            thread_id, "progress", task_id=job.task_id, kind="consult_reply", text=answer, peer=target_id
        )
        if not answer:
            return json.dumps({"ok": False, "member": target_id, "name": name, "note": note}, ensure_ascii=False)
        run.note(
            {
                "type": EVENT_CONSULT,
                "from": job.member_id,
                "from_name": job.name,
                "to": target_id,
                "to_name": name,
                "question": question,
                "answer": answer,
            }
        )
        return json.dumps({"ok": True, "member": target_id, "name": name, "answer": answer}, ensure_ascii=False)

    async def _reply(question_id: str = "", answer: str = "") -> str:
        consult = next((q for q in job.questions if q.id == question_id.strip() and not q.answer.done()), None)
        if consult is None:
            return _error("question_not_found", "没有这个提问，或已经回答过")
        if not answer.strip():
            return _error("answer_required", "回答不能为空")
        consult.answer.set_result(answer.strip()[:TASK_SUMMARY_CHARS])
        job.questions.remove(consult)
        return json.dumps({"ok": True, "note": f"已回复{consult.asker_name}，接着做你的事。"}, ensure_ascii=False)

    reply = StructuredTool.from_function(
        coroutine=_reply, name=REPLY_COLLEAGUE_TOOL_NAME, description=_REPLY_DESCRIPTION, args_schema=_ReplyInput
    )
    if not others:
        return [reply]
    ask = StructuredTool.from_function(
        coroutine=_ask, name=ASK_COLLEAGUE_TOOL_NAME, description=_ASK_DESCRIPTION, args_schema=_AskInput
    )
    return [ask, reply]
