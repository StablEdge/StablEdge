"""``team_wait``：负责人等后台成员交回，或等用户在群里说话。

阻塞到任一事件发生：成员交付 / 提问 / 失败 / 被中止，或用户发了新消息；超时就交回各成员当前的进度。
返回里总带着还没验收通过的卡片，提醒负责人全部验收后再回复用户；这一轮超了团队预算时带上 ``budget``，
提醒他收尾。
成员之间的问答跟着交回，自己不唤醒负责人。用户直接 @ 成员的轮次不设超时：这一轮就是等他们做完。
"""

from __future__ import annotations

import asyncio
import contextlib
import json
from typing import Any

from pydantic import BaseModel, Field

from app.agent.team.budget import budget_status
from app.agent.team.constants import (
    EVENT_CONSULT,
    EVENT_DELIVERED,
    EVENT_QUESTION,
    TEAM_WAIT_DEFAULT_SECONDS,
    TEAM_WAIT_MAX_SECONDS,
    TEAM_WAIT_MIN_SECONDS,
    TEAM_WAIT_TOOL_NAME,
)
from app.agent.team.policy import team_from
from app.agent.team.task_client import open_cards, pending_note
from app.agent.team.team_runs import TeamRun, find_run
from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool, StructuredTool
from app.runtime.context import current_thread_id

_DESCRIPTION = (
    "等后台成员交回结果，或等用户在群里发新消息。有事件就立刻返回：成员交付（done 打勾与否）、提问、失败，"
    "以及用户的新消息；等到 seconds 秒还没有就返回各成员当前在做什么。"
    "返回里会列出还没验收的卡片。派完活就调它；不要在成员还在干活时结束这一轮。"
)
_NOT_TICKED = "他没打勾，先用 team_member 带上 task_id 问清楚原因，或者看了原因后重新派；不要直接当成完成。"
_MISSING = "他没有调用 submit_task 就结束了，按没打勾处理。"
_ANSWER = "他在等你回复：能答就用 team_member 带上 task_id 把答复派给他；你也定不了时用 ask_user 问用户。"
_TICKED = "他打了勾，核对交付后用 team_task 验收或打回。"
_UNREAD = "这些补充要求他没来得及看到，需要的话接着派给他。"
_TIMEOUT = "还没有人交回。可以继续 team_wait，或用 team_member 的 steer 调整要求。"
_IDLE = "现在没有成员在干活，也没有新消息。"
_OVER_BUDGET = (
    "这一轮已用 {spent} token，超过团队预算 {limit}。不要再派新活：验收手上的交付，"
    "还在干活的成员可以等他交回，然后就回复用户，说明哪些没做完。"
)


class _WaitInput(BaseModel):
    seconds: int = Field(
        default=TEAM_WAIT_DEFAULT_SECONDS,
        ge=TEAM_WAIT_MIN_SECONDS,
        le=TEAM_WAIT_MAX_SECONDS,
        description="最多等多少秒",
    )


def _annotate(event: dict[str, Any]) -> dict[str, Any]:
    note = ""
    if event.get("type") == EVENT_DELIVERED:
        note = _MISSING if event.pop("missing", False) else (_TICKED if event.get("ticked") else _NOT_TICKED)
    elif event.get("type") == EVENT_QUESTION:
        note = _ANSWER
    if event.get("unread_steer"):
        note = f"{note} {_UNREAD}".strip()
    return {**event, "note": note} if note else event


async def wait_for_events(run: TeamRun | None, seconds: int) -> tuple[list[dict[str, Any]], bool]:
    """返回 (事件, 是否超时)。没人在干活又没有事件时立刻返回。"""
    if run is None:
        return [], False
    if not run.events and run.jobs:
        timeout = None if run.direct else seconds
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(run.wake.wait(), timeout)
    events = run.take()
    woke = any(event.get("type") != EVENT_CONSULT for event in events)
    return [_annotate(event) for event in events], not woke and bool(run.jobs)


async def _wait(seconds: int = TEAM_WAIT_DEFAULT_SECONDS, config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    team = team_from(dict((config or {}).get("metadata") or {}))
    thread_id = current_thread_id.get() or ""
    if team is None or not thread_id:
        return "Error: team_wait 只在办公室对话里可用。"
    run = find_run(thread_id)
    events, timed_out = await wait_for_events(run, seconds)
    running = [
        {"task_id": job.task_id, "member": job.member_id, "name": job.name, "doing": job.doing}
        for job in (run.jobs.values() if run else [])
    ]
    cards = await open_cards(thread_id, team)
    payload: dict[str, Any] = {"events": events, "running": running, "unreviewed": cards}
    notes = [_TIMEOUT if timed_out else (_IDLE if not events and not running else ""), pending_note(cards)]
    budget = await budget_status(team, thread_id)
    if budget is not None:
        payload["budget"] = budget
        notes.append(_OVER_BUDGET.format(**budget))
    payload["note"] = " ".join(note for note in notes if note)
    return json.dumps(payload, ensure_ascii=False)


def create_team_wait_tool() -> BaseTool:
    return StructuredTool.from_function(
        coroutine=_wait,
        name=TEAM_WAIT_TOOL_NAME,
        description=_DESCRIPTION,
        args_schema=_WaitInput,
    )
