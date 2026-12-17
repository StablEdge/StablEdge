"""``role_knowledge``：查自己这个角色的私有资料；以及宿主上传资料后请求建索引的接口。

负责人用的那一份按本轮团队快照取角色 id，成员的那一份在派活时按成员 id 绑定，各自只读自己的文件夹。
"""

from __future__ import annotations

import asyncio
import json
from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field

from app.agent.team import knowledge
from app.agent.team.constants import KNOWLEDGE_READ_MAX_SEGMENTS, KNOWLEDGE_SEARCH_LIMIT, ROLE_KNOWLEDGE_TOOL_NAME
from app.agent.team.policy import team_from
from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool, StructuredTool

router = APIRouter()

_DESCRIPTION = (
    "查你这个角色的私有资料（用户放进来的文档，只有你能看到）。"
    "action：list 看有哪些文件；search 按关键词找（query，空格分隔），返回文件名、段号和摘录；"
    "read 读某个文件的正文（file，从 segment 段起读 count 段）。先 search 再 read 命中的那几段。"
)


class _KnowledgeInput(BaseModel):
    action: Literal["list", "search", "read"]
    query: str = Field(default="", description="search 的关键词")
    file: str = Field(default="", description="read 的文件名（list / search 结果里的）")
    segment: int = Field(default=0, ge=0, description="read 从第几段开始（search 结果里的 segment）")
    count: int = Field(default=1, ge=1, le=KNOWLEDGE_READ_MAX_SEGMENTS, description="read 读几段")


def _list(role_id: str) -> str:
    files = knowledge.build_index(role_id)
    if not files:
        return "（你还没有资料。）"
    rows = [
        {"file": name, "segments": entry.get("segments", 0)}
        if entry.get("readable")
        else {"file": name, "readable": False}
        for name, entry in files.items()
    ]
    return json.dumps({"files": rows}, ensure_ascii=False)


def _answer(role_id: str, args: _KnowledgeInput) -> str:
    if args.action == "list":
        return _list(role_id)
    if args.action == "search":
        if not args.query.strip():
            return "Error: search 需要 query。"
        hits = knowledge.search(role_id, args.query, KNOWLEDGE_SEARCH_LIMIT)
        return json.dumps({"hits": hits}, ensure_ascii=False) if hits else "资料里没有找到相关内容。"
    if not args.file.strip():
        return "Error: read 需要 file。"
    page = knowledge.read(role_id, args.file.strip(), args.segment, args.count)
    if page is None:
        return "Error: 没有这个文件，或者这个文件读不出文字。先用 list 看看。"
    return json.dumps(page, ensure_ascii=False)


def create_role_knowledge_tool(role_id: str | None = None) -> BaseTool:
    """``role_id`` 为空时是负责人那一份，按本轮团队快照取负责人的角色 id。"""

    async def _run(
        action: str,
        query: str = "",
        file: str = "",
        segment: int = 0,
        count: int = 1,
        config: RunnableConfig = None,  # type: ignore[assignment]
    ) -> str:
        args = _KnowledgeInput(action=action, query=query, file=file, segment=segment, count=count)  # type: ignore[arg-type]
        meta = dict((config or {}).get("metadata") or {})
        role = role_id or str(((team_from(meta) or {}).get("lead") or {}).get("id") or "")
        if not role or knowledge.role_dir(role) is None:
            return "Error: role_knowledge 只在办公室对话里可用。"
        return await asyncio.to_thread(_answer, role, args)

    return StructuredTool.from_function(
        coroutine=_run,
        name=ROLE_KNOWLEDGE_TOOL_NAME,
        description=_DESCRIPTION,
        args_schema=_KnowledgeInput,
    )


class KnowledgeIndexRequest(BaseModel):
    role_id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


@router.post("/team/role-knowledge/index")
async def index_role_knowledge(req: KnowledgeIndexRequest) -> dict[str, int]:
    files = await asyncio.to_thread(knowledge.build_index, req.role_id)
    return {"files": len(files), "readable": sum(1 for entry in files.values() if entry.get("readable"))}
