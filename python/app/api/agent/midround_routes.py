"""轮中送达的补写查询：``POST /midround-deliveries``。

宿主在流断开（读流出错 / EOF 没有收尾帧）或用户停止后合成收尾帧之前调用：sidecar 的
done / error 帧已经带不到前端了，这里交还本条流已注入的送达（``MidRoundDeliveryLedger``），
宿主附到合成的收尾帧上，前端按 ``delivery_id`` 补写。只认本机回环 + shutdown token；只读，
重复查询无副作用。
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app.agent import midround_ledger
from app.api.transport import require_host_internal

router = APIRouter()


class MidRoundLedgerRequest(BaseModel):
    thread_id: str = Field(min_length=1)
    stream_id: str = ""


@router.post("/midround-deliveries")
async def midround_deliveries(req: MidRoundLedgerRequest, request: Request) -> dict[str, Any]:
    require_host_internal(request)
    return {"success": True, "data": dict(midround_ledger.ledger(req.thread_id, req.stream_id or None))}
