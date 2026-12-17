"""``ask_lead``：成员缺信息时向负责人提问。

成员不能直接问用户。提问后这一轮就结束，问题作为成员在群里的发言交回负责人；
负责人回答时再派给同一个成员，成员是持久实例，接着原来的进度做。
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field

from app.agent.team.constants import ASK_LEAD_TOOL_NAME, SUBMIT_TASK_TOOL_NAME
from app.primitives.messages import HumanMessage
from app.primitives.tools import StructuredTool


class _AskLeadInput(BaseModel):
    question: str = Field(description="要问负责人的问题：说清卡在哪里、需要他定什么，可附上你倾向的选项")


async def _ask_lead(question: str) -> str:
    return "问题已交给负责人。现在停止调用工具，简短说一句在等回复即可；负责人回复后会接着派给你。"


ask_lead = StructuredTool.from_function(
    coroutine=_ask_lead,
    name=ASK_LEAD_TOOL_NAME,
    description=(
        "向负责人提问。缺少关键信息、方向拿不准、需要别人定夺时使用；你不能直接问用户。"
        "问完这一轮就结束，负责人回复后会把答复派给你，你接着原来的进度做。能自己查到的不要问。"
    ),
    args_schema=_AskLeadInput,
)


def this_run(messages: list[Any]) -> list[Any]:
    """成员这一轮新增的消息：最后一条任务（HumanMessage）之后。"""
    for index in range(len(messages) - 1, -1, -1):
        if isinstance(messages[index], HumanMessage):
            return messages[index + 1 :]
    return list(messages)


def asked_question(messages: list[Any]) -> str:
    """这一轮最后一次收尾是提问时返回问题；交付了或没提问时为空。"""
    for message in reversed(this_run(messages)):
        for call in reversed(getattr(message, "tool_calls", None) or []):
            if call.get("name") == SUBMIT_TASK_TOOL_NAME:
                return ""
            if call.get("name") == ASK_LEAD_TOOL_NAME:
                return str((call.get("args") or {}).get("question") or "").strip()
    return ""
