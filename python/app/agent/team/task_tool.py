"""``team_task``：负责人验收卡片（通过 / 打回），或看这间办公室所有卡片的状态。

打回必须写原因，原因会附在下一次派给该成员的任务前面。验收结果后面总带着还没验收的卡片。
"""

from __future__ import annotations

import json
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.agent.team.constants import TEAM_TASK_TOOL_NAME
from app.agent.team.experience import settle_experience, take_lesson
from app.agent.team.knowledge_tool import create_role_knowledge_tool
from app.agent.team.member_tool import create_team_member_tool
from app.agent.team.policy import team_from
from app.agent.team.role_memory import create_role_memory_tool
from app.agent.team.task_client import (
    TeamTaskError,
    call_team_task,
    card_line,
    member_names,
    pending_note,
    unreviewed,
)
from app.agent.team.wait_tool import create_team_wait_tool
from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool, StructuredTool
from app.runtime.context import current_thread_id

_DESCRIPTION = (
    "验收成员交付的卡片。action=accept 通过；action=reject 打回，reason 必填，写清哪里不合格、要怎么改，"
    "之后用 team_member 带上 task_id 把它再派给他。action=list 看这间办公室所有卡片。"
    "只能验收待验收（成员打了勾）的卡片。"
)
_REJECTED = "已打回。用 team_member 带上 task_id 再派给他，打回原因会自动附上。"


class _TeamTaskInput(BaseModel):
    action: Literal["accept", "reject", "list"]
    task_id: str = Field(default="", description="accept / reject 的卡片 id")
    reason: str = Field(default="", description="reject 必填：不合格的地方与修改要求；accept 可写一句评语")


async def _run(
    engine: Any,
    action: str,
    task_id: str = "",
    reason: str = "",
    config: RunnableConfig = None,  # type: ignore[assignment]
) -> str:
    team = team_from(dict((config or {}).get("metadata") or {}))
    thread_id = current_thread_id.get() or ""
    if team is None or not thread_id:
        return "Error: team_task 只在办公室对话里可用。"
    names = member_names(team)
    try:
        if action == "list":
            data = await call_team_task(thread_id, "list")
            return json.dumps(
                {"tasks": [card_line(task, names) for task in data.get("tasks") or []]}, ensure_ascii=False
            )
        if not task_id.strip():
            return "Error: accept / reject 需要 task_id。"
        if action == "reject" and not reason.strip():
            return "Error: 打回要写原因（reason）。"
        data = await call_team_task(
            thread_id, "review", task_id=task_id.strip(), accept=action == "accept", reason=reason
        )
        listed = await call_team_task(thread_id, "list")
    except TeamTaskError as error:
        return f"Error: {error}"
    if action == "accept":
        await settle_experience(engine, thread_id, task_id.strip())
    else:
        take_lesson(thread_id, task_id.strip())
    task: dict[str, Any] = dict(data.get("task") or {})
    cards = unreviewed(list(listed.get("tasks") or []), names)
    notes = [_REJECTED if action == "reject" else "", pending_note(cards) or "所有卡片都验收通过了，可以回复用户。"]
    payload = {"ok": True, **card_line(task, names), "unreviewed": cards, "note": " ".join(n for n in notes if n)}
    return json.dumps(payload, ensure_ascii=False)


def create_team_task_tool(engine: Any = None) -> BaseTool:
    """验收通过时用成员的模型整理他交付时写的心得，所以要拿到 engine。"""

    async def _bound(
        action: str,
        task_id: str = "",
        reason: str = "",
        config: RunnableConfig = None,  # type: ignore[assignment]
    ) -> str:
        return await _run(engine, action, task_id, reason, config)

    return StructuredTool.from_function(
        coroutine=_bound,
        name=TEAM_TASK_TOOL_NAME,
        description=_DESCRIPTION,
        args_schema=_TeamTaskInput,
    )


def create_team_tools(engine: Any, base_tools: list[BaseTool], skill_registry: Any) -> list[BaseTool]:
    """负责人的团队工具：派活、等待、验收、角色记忆与私有资料；只在办公室对话里可见（``policy.filter_team_tools``）。"""
    return [
        create_team_member_tool(engine, base_tools, skill_registry),
        create_team_wait_tool(),
        create_team_task_tool(engine),
        create_role_memory_tool(),
        create_role_knowledge_tool(),
    ]
