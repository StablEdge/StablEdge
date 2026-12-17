"""`/cancel` 与 `/usage` 路由。

线程持久化由 host 端负责，sidecar 不提供线程列表。`/cancel` 走
`require_host_internal` + 取消状态机。

**wire 字段约束（向后兼容）**：

- `cancelled: bool` — 历史字段，**永远** `True`。旧前端只看这个字段判断
  "我喊取消是不是被服务端听到了"，业务上 noop / armed 也算"听到了"，所以
  保持 True 不破坏旧消费者。
- `state: "cancelled" | "completed_noop" | "armed"` — 新增字段，给愿意区
  分"真中止"/"流早就结束了"/"先取消等注册"的前端用。
"""

from __future__ import annotations

from fastapi import APIRouter, Request

from app.agent.context.compact_audit import query_compaction_outcomes
from app.agent.context.db_writer import run_read
from app.agent.context.usage_log import query_thread_usage
from app.api.transport import require_host_internal
from app.tools.delegate_cancel import cancel_subagent

from .cancel_state import _cancel_stream
from .contracts import CancelStreamRequest, CancelSubagentRequest

router = APIRouter()


@router.post("/cancel")
async def cancel_stream(req: CancelStreamRequest, request: Request):
    require_host_internal(request)
    outcome = await _cancel_stream(req.thread_id, req.stream_id)
    return {"success": True, "data": {"cancelled": True, "state": outcome}}


@router.post("/cancel-subagent")
async def cancel_subagent_route(req: CancelSubagentRequest, request: Request):
    """单独中止一个正在运行的子任务；主对话继续。`state` 为 `cancelled` / `not_running`。"""
    require_host_internal(request)
    outcome = cancel_subagent(req.thread_id, req.worker_id)
    return {"success": True, "data": {"state": outcome}}


@router.get("/usage/{thread_id}")
async def get_thread_usage(thread_id: str, segment_id: str | None = None):
    """用量环重建：从持久 `llm_call_usage` 对照表回填某 thread 的占用 + 累计。

    用量环前端态只在内存，重开桌面端后丢失；本端点让前端在加载/切换会话时
    从对照表恢复。无记录返回 `data: null`，前端按空环处理。
    """
    data = await run_read(lambda: query_thread_usage(thread_id, usage_segment_id=segment_id))
    return {"success": True, "data": data}


@router.get("/compaction-outcomes")
async def get_compaction_outcomes(thread_id: str | None = None):
    """后台压缩去向统计（换入 / 轮后送达 / 白做及原因）；不给 ``thread_id`` 时汇总全部会话。"""
    data = await run_read(lambda: query_compaction_outcomes(thread_id))
    return {"success": True, "data": data}
