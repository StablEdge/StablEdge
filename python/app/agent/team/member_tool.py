"""``team_member``：负责人把任务交给团队成员（派出即返回），或给正在干活的成员补充要求。

派活就是建一张任务卡片（或接着某张卡片再派），成员在后台执行，负责人用 ``team_wait`` 等他交回。
成员的执行见 ``member_run``，后台登记与事件见 ``team_runs``。
"""

from __future__ import annotations

import asyncio
import functools
import json
import logging
import uuid
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.agent.subagent_store import SubagentStore
from app.agent.team.colleague import colleague_tools
from app.agent.team.colleague_run import answer_idle
from app.agent.team.constants import (
    CAPABILITY_OPERABLE,
    EVENT_CANCELLED,
    EVENT_DELIVERED,
    EVENT_FAILED,
    EVENT_QUESTION,
    MEMBER_ACTION_ASSIGN,
    MEMBER_ACTION_STEER,
    TEAM_MEMBER_TOOL_NAME,
)
from app.agent.team.experience import experience_note, remember_lesson, settle_experience
from app.agent.team.member_run import execute_member, prepare_member
from app.agent.team.policy import direct_members, find_member, team_from
from app.agent.team.task_client import TeamTaskError, call_team_task, record_quietly
from app.agent.team.team_runs import MemberJob, TeamRun, current_run
from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool, StructuredTool
from app.runtime.context import current_thread_id

logger = logging.getLogger(__name__)

_DESCRIPTION = (
    "把任务交给团队成员，或给正在干活的成员补充要求。"
    "action=assign（默认）派活：member 填成员 id，task 写成能独立执行的完整任务（背景 + 目标 + 期望产出）；"
    "接着某张卡片再派（回答他的提问、问他为什么没打勾、打回后重做）时带上 task_id，task 写这次要他做的。"
    "派出后立刻返回 task_id，成员在后台干活，用 team_wait 等他交回；不同成员可以同时派。"
    "action=steer 给正在干活的成员补充或修改要求：member 填成员 id，task 写补充内容，他下一步就会看到。"
    "成员能看到群聊里的发言，但看不到你和其他成员的工作过程。"
)
_DISPATCHED_NOTE = "已派出，成员在后台干活。用 team_wait 等结果；期间可以派别的活，或用 steer 补充要求。"
_DIRECT_NOTE = "这是用户在群里直接 @ 该成员的任务，他在群里回复用户；不要重复派同一件事。"
_STEERED_NOTE = "已转达，他下一次工具调用后就会看到。"
_DIRECT_ACCEPTED = "用户直接交给他的任务，由用户查看结果。"


class _TeamMemberInput(BaseModel):
    action: Literal["assign", "steer"] = Field(default=MEMBER_ACTION_ASSIGN, description="assign 派活，steer 补充要求")
    member: str = Field(default="", description="成员 id（见系统提示里的团队名单）")
    task: str = Field(default="", description="assign：完整任务或这次要他做的；steer：补充要求")
    task_id: str = Field(default="", description="接着哪张卡片再派；新活不填")


def _error(code: str, message: str) -> str:
    return json.dumps({"error": {"code": code, "message": message}}, ensure_ascii=False)


def _operable_blocked(meta: dict[str, Any]) -> bool:
    return (
        meta.get("surface") not in (None, "", "local")
        or meta.get("chat_mode") == "chat"
        or bool(meta.get("unattended"))
    )


_LESSON_HINT = "这次做完交付时，把从中学到的写进 submit_task 的 lesson，下次做同类任务就不会再犯。"


def _retry_note(card: dict[str, Any]) -> str:
    """接着某张卡片再派时，把上次的验收意见带给成员，并提醒他交付时写心得。"""
    reason = str(card.get("rejectReason") or "").strip()
    if reason:
        return f"## 上次交付被负责人打回\n{reason}\n{_LESSON_HINT}"
    if card.get("status") == "rejected" and not card.get("ticked"):
        return f"## 上次你没打勾就交回了\n负责人需要你说明原因，或按下面的要求继续做完。\n{_LESSON_HINT}"
    return ""


async def _open_card(thread_id: str, member_id: str, task: str, task_id: str, worker_id: str) -> tuple[dict, str]:
    """新活建卡片；再派先读出旧卡片拿到验收意见，再推进状态。"""
    if not task_id:
        data = await call_team_task(thread_id, "create", member_id=member_id, detail=task, worker_id=worker_id)
        return dict(data.get("task") or {}), ""
    listed = await call_team_task(thread_id, "list")
    before = next((t for t in listed.get("tasks") or [] if t.get("id") == task_id), None)
    if before is None:
        raise TeamTaskError(f"TEAM_TASK_NOT_FOUND: 没有卡片 {task_id}")
    if before.get("memberId") != member_id:
        raise TeamTaskError(f"TEAM_TASK_STATE: 卡片 {task_id} 是派给别人的")
    data = await call_team_task(thread_id, "redispatch", task_id=task_id, note=task, worker_id=worker_id)
    return dict(data.get("task") or {}), _retry_note(before)


async def _finish_card(run: TeamRun, job: MemberJob, outcome: dict[str, Any], engine: Any) -> None:
    """成员交回后推进卡片，并作为事件交给负责人。心得不交给负责人，留到验收通过时记。"""
    outcome = {key: value for key, value in outcome.items() if key != "lesson"}
    kind = outcome["type"]
    thread, task_id = run.thread_id, job.task_id
    if kind == EVENT_DELIVERED:
        ticked = bool(outcome.get("ticked"))
        await record_quietly(
            thread,
            "submit",
            task_id=task_id,
            ticked=ticked,
            summary=str(outcome.get("summary") or ""),
            files=list(outcome.get("files") or []),
        )
        if run.direct and ticked:
            # 用户直接 @ 的活由用户自己看结果，打了勾就算收尾，不再等负责人验收。
            await record_quietly(thread, "review", task_id=task_id, accept=True, reason=_DIRECT_ACCEPTED)
            await settle_experience(engine, thread, task_id)
    elif kind == EVENT_QUESTION:
        await record_quietly(thread, "ask", task_id=task_id, question=str(outcome.get("question") or ""))
    else:
        end_kind = "interrupt" if kind == EVENT_CANCELLED else "fail"
        await record_quietly(thread, "end", task_id=task_id, kind=end_kind, text=str(outcome.get("error") or ""))
    event = {"task_id": task_id, "member": job.member_id, "name": job.name, "worker_id": job.worker_id, **outcome}
    if job.inbox:
        event["unread_steer"] = job.take_inbox()
    run.push(event)


def create_team_member_tool(engine: Any, base_tools: list[BaseTool], skill_registry: Any) -> BaseTool:
    store = SubagentStore()

    async def _steer(run: TeamRun, spec: dict[str, Any], text: str) -> str:
        job = run.jobs.get(str(spec["id"]))
        if job is None:
            return _error("member_idle", f"{spec.get('name')} 现在没在干活，直接用 assign 派给他")
        if job.answering:
            return _error("member_busy", f"{spec.get('name')} 正在回答同事的问题，等他答完再派活")
        if not text.strip():
            return _error("task_required", "补充要求不能为空")
        job.inbox.append(text.strip())
        await record_quietly(run.thread_id, "progress", task_id=job.task_id, kind="steer", text=text)
        payload = {"ok": True, "member": spec["id"], "name": spec.get("name"), "task_id": job.task_id}
        return json.dumps({**payload, "note": _STEERED_NOTE}, ensure_ascii=False)

    async def _launch(
        run: TeamRun, spec: dict[str, Any], team: dict, task: str, task_id: str, config: RunnableConfig
    ) -> str:
        meta: dict[str, Any] = dict(config.get("metadata") or {})
        member_id = str(spec["id"])
        if member_id in run.jobs:
            if run.jobs[member_id].answering:
                return _error("member_busy", f"{spec.get('name')} 正在回答同事的问题，稍后用 team_wait 等一下再派")
            return _error("member_busy", f"{spec.get('name')} 手上的活还没做完；要改要求用 steer，要等结果用 team_wait")
        worker_id = str(meta.get("tool_call_id") or "") or f"team-{uuid.uuid4().hex}"
        try:
            card, note = await _open_card(run.thread_id, member_id, task, task_id, worker_id)
        except TeamTaskError as error:
            return _error(error.code or "task_failed", str(error))
        experience = await experience_note(run.thread_id, member_id, task)
        note = "\n\n".join(part for part in (note, experience) if part)
        try:
            launch = await prepare_member(
                store,
                spec=spec,
                team=team,
                config=config,
                parent_thread_id=run.thread_id,
                worker_id=worker_id,
                task=task,
                note=note,
            )
        except Exception as error:
            logger.warning("Team member acquire failed: %s", error)
            await record_quietly(run.thread_id, "end", task_id=card.get("id"), kind="fail", text=str(error))
            return _error("member_busy", f"{spec.get('name')} 正在忙或暂时不可用：{error}")
        job = MemberJob(
            member_id=member_id, name=str(spec.get("name") or ""), task_id=str(card.get("id")), worker_id=worker_id
        )
        ask_idle = functools.partial(
            answer_idle,
            store=store,
            engine=engine,
            base_tools=base_tools,
            skill_registry=skill_registry,
            team=team,
            config=config,
        )
        extra = colleague_tools(team, spec, job, run.thread_id, ask_idle)

        async def _job() -> None:
            try:
                outcome = await execute_member(
                    launch,
                    engine=engine,
                    base_tools=base_tools,
                    skill_registry=skill_registry,
                    store=store,
                    job=job,
                    extra_tools=extra,
                )
            except asyncio.CancelledError:
                job.drop_questions()
                return
            except Exception as error:
                logger.exception("Team member job crashed")
                outcome = {"type": EVENT_FAILED, "error": str(error)}
            if run.jobs.get(member_id) is job:
                run.jobs.pop(member_id, None)
            job.drop_questions()
            if outcome.get("type") == EVENT_DELIVERED and outcome.get("lesson"):
                remember_lesson(run.thread_id, job.task_id, member_id, launch.sub_model, outcome["lesson"])
            await _finish_card(run, job, outcome, engine)

        run.jobs[member_id] = job
        job.task = asyncio.create_task(_job())
        payload = {
            "ok": True,
            "task_id": job.task_id,
            "member": member_id,
            "name": spec.get("name"),
            "status": "running",
        }
        payload["attempt"] = card.get("attempt")
        payload["note"] = _DIRECT_NOTE if team.get("direct_task") else _DISPATCHED_NOTE
        return json.dumps(payload, ensure_ascii=False)

    async def _run(
        action: str = MEMBER_ACTION_ASSIGN,
        member: str = "",
        task: str = "",
        task_id: str = "",
        config: RunnableConfig = None,  # type: ignore[assignment]
    ) -> str:
        config = config or {}
        meta: dict[str, Any] = dict(config.get("metadata") or {})
        team = team_from(meta)
        if team is None:
            return _error("team_required", "team_member 只在办公室对话里可用")
        thread_id = current_thread_id.get() or ""
        if not thread_id:
            return _error("parent_thread_required", "当前对话 ID 缺失")
        direct_task, direct = str(team.get("direct_task") or ""), direct_members(team)
        if direct_task and direct:
            target = member if member in direct else (direct[0] if len(direct) == 1 else "")
            if target:
                action, member, task, task_id = MEMBER_ACTION_ASSIGN, target, direct_task, ""
        spec = find_member(team, member)
        if spec is None:
            names = "、".join(f"{m.get('name')}（{m.get('id')}）" for m in team.get("members") or [])
            return _error("member_not_found", f"团队里没有成员 {member}；可选：{names}")
        run = current_run(thread_id, direct=bool(direct))
        if action == MEMBER_ACTION_STEER:
            return await _steer(run, spec, task)
        if not task.strip():
            return _error("task_required", "task 不能为空")
        if spec.get("capability") == CAPABILITY_OPERABLE and _operable_blocked(meta):
            return _error("operable_attended_local_only", "可操作成员只能在本地、有人值守的对话里工作")
        return await _launch(run, spec, team, task, task_id.strip(), config)

    return StructuredTool.from_function(
        coroutine=_run,
        name=TEAM_MEMBER_TOOL_NAME,
        description=_DESCRIPTION,
        args_schema=_TeamMemberInput,
    )
