"""``POST /team/lead-message``：负责人这一轮还在跑时，用户在群里说的话交给他。

宿主命令 ``team_lead_message`` 转过来；``accepted`` 为 False 表示这一轮已经不在等了
（或是只 @ 一个成员的轮次），前端改为排成下一轮发送。
"""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel, Field

from app.agent.team.knowledge_tool import router as knowledge_router
from app.agent.team.team_runs import post_user_message

router = APIRouter()
router.include_router(knowledge_router)


class LeadMessageRequest(BaseModel):
    thread_id: str = Field(min_length=1, max_length=128)
    text: str = Field(min_length=1, max_length=20_000)


@router.post("/team/lead-message")
async def lead_message(req: LeadMessageRequest) -> dict[str, bool]:
    return {"accepted": post_user_message(req.thread_id, req.text.strip())}
