"""没开跑就结束的子代理卡片收尾：排队超时 / 中止、实例锁失败、沙箱准备失败共用同一份 ``worker_done``。"""

from __future__ import annotations

from typing import TYPE_CHECKING

from app.tools.delegate_constants import SUBAGENT_EVENT_WORKER_DONE

if TYPE_CHECKING:
    from app.tools.delegate_run import SubagentRun


async def close_card(run: SubagentRun, answer: str, *, cancelled: bool, error_type: str) -> None:
    """外发 ``worker_done(success=false)``，否则卡片会一直停在「排队中」或「准备中」。"""
    await run.emit(
        SUBAGENT_EVENT_WORKER_DONE,
        {
            "worker_id": run.worker_id,
            "title": run.display_title,
            "answer": "" if cancelled else answer,
            "success": False,
            "cancelled": cancelled,
            "agent_name": run.name,
            "model_key": run.sub_model,
            "error_type": error_type,
        },
    )
