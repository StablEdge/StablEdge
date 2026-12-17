"""后台子代理的 `/workers/poll`、`/workers/claim`、`/workers/settle` 与用户对话路由。

派出子代理的那一轮结束后，它的过程事件不再有流可走，前端用 poll 按游标拉取并接回原来的
卡片；做完的结论在没有轮次可插入时由前端（或渠道回路）claim，再用它唤醒新的一轮。claim 带
租约：唤醒消息落库后 settle(delivered=true) 确认；发不出去时 settle(delivered=false) 释放，超时
没有确认也会回到待送达。

轮后完成的后台压缩（``kind="compaction"``）不唤醒新一轮：前端按 kind 认领，拿到摘要载荷后校验、写摘要段并落盘，
再 settle(delivered=true)；校验不过用 settle(discard=true) 作废（非阻断式上下文压缩设计 §5.2）。
用户在提示条上取消压缩走 ``/workers/cancel-compaction``：流内、轮后在跑、做完待认领三种情况都能取消。

用户在子代理标签页里说话（方案 §2.3）：子代理运行中走 `/workers/steer` 作为插话，已交付且实例还在时
走 `/workers/message` 在同一实例上续一轮。``worker_id`` 可以是任一轮的 worker，也可以是子代理实例线程。
结果里的 ``error.code`` 见 docs/error-codes.md §9。
"""

from __future__ import annotations

import json

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app import sidecar_shutdown
from app.agent.nodes.background_inbox import format_background_results
from app.agent.prompts.definition_keys import FROM_USER
from app.api.transport import require_host_internal
from app.tools import delegate_background as bg
from app.tools import delegate_dialog
from app.tools.delegate_cancel import running_workers

from .cancel_state import thread_stream_registered
from .compact_handoff import cancel_compaction, settle_compaction_aware

router = APIRouter()

#: poll 快照里本进程的存活信息（与前端 ``workerLiveness.ts`` 一致）：前端据此把 sidecar 重启后库里还停在
#: running 的子代理卡片收尾。主流还登记着时，它派的子代理可能还在沙箱队列里、没登记到 ``_running``。
POLL_LIVE_KEY = "live"
POLL_LIVE_STREAM_KEY = "stream_active"
POLL_LIVE_WORKERS_KEY = "workers"


class WorkersPollRequest(BaseModel):
    thread_id: str = Field(min_length=1)
    cursor: int = Field(default=0, ge=0)
    wait_ms: int = Field(default=0, ge=0)


class WorkersClaimRequest(BaseModel):
    thread_id: str = Field(min_length=1)
    #: 缺省只认领会唤醒新一轮的结论；给了则只认领该 kind（如 ``compaction``）。
    kind: str | None = None


class WorkersSettleRequest(BaseModel):
    thread_id: str = Field(min_length=1)
    claim_id: str = Field(min_length=1)
    delivered: bool
    discard: bool = False


class WorkersCancelCompactionRequest(BaseModel):
    thread_id: str = Field(min_length=1)
    compaction_id: str = Field(min_length=1)


class WorkersDialogRequest(BaseModel):
    thread_id: str = Field(min_length=1)
    worker_id: str = Field(min_length=1)
    message: str = ""


@router.post("/workers/poll")
async def poll_workers(req: WorkersPollRequest, request: Request):
    require_host_internal(request)
    # sidecar 退出时不再等，带当前快照返回（Q-286）。
    data = await sidecar_shutdown.unless_exiting(
        bg.poll(req.thread_id, req.cursor, req.wait_ms),
        lambda: bg.snapshot(req.thread_id, req.cursor),
    )
    data[POLL_LIVE_KEY] = {
        POLL_LIVE_STREAM_KEY: thread_stream_registered(req.thread_id),
        POLL_LIVE_WORKERS_KEY: running_workers(req.thread_id),
    }
    return {"success": True, "data": data}


@router.post("/workers/claim")
async def claim_workers(req: WorkersClaimRequest, request: Request):
    require_host_internal(request)
    claim_id, results = bg.claim_finished(req.thread_id, req.kind)
    content = format_background_results(results) if results and req.kind not in bg.RUNTIME_KINDS else ""
    return {"success": True, "data": {"claim_id": claim_id, "results": results, "content": content}}


@router.post("/workers/settle")
async def settle_workers(req: WorkersSettleRequest, request: Request):
    require_host_internal(request)
    settled = settle_compaction_aware(req.thread_id, req.claim_id, req.delivered, req.discard)
    return {"success": True, "data": {"settled": settled}}


@router.post("/workers/cancel-compaction")
async def cancel_compaction_worker(req: WorkersCancelCompactionRequest, request: Request):
    require_host_internal(request)
    return {"success": True, "data": {"cancelled": cancel_compaction(req.thread_id, req.compaction_id)}}


@router.post("/workers/steer")
async def steer_worker(req: WorkersDialogRequest, request: Request):
    require_host_internal(request)
    result = await delegate_dialog.steer(req.thread_id, req.worker_id, req.message, FROM_USER)
    return {"success": True, "data": json.loads(result)}


@router.post("/workers/message")
async def message_worker(req: WorkersDialogRequest, request: Request):
    require_host_internal(request)
    result = await delegate_dialog.message(req.thread_id, req.worker_id, req.message, source=FROM_USER)
    return {"success": True, "data": json.loads(result)}
