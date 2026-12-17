"""运行环境信号（``/api/v1/runtime``）：时钟跳变通知 ``POST /clock-gap``。

宿主（``src-tauri/src/sidecar_wake.rs``）在系统唤醒或检测到时钟跳变后调用，sidecar 给正在读的
模型流起一个宽限期，到点仍一行没收到的按读超时断开重试（见 ``app.llm.proxy.stall_watch``）。
``gap_ms`` / ``source`` 只记日志，不参与判定。只认本机回环 + shutdown token；重复通知无害。
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app.api.transport import require_host_internal
from app.llm.proxy import stall_watch

logger = logging.getLogger(__name__)

router = APIRouter()

#: 宿主上报的来源标记最长长度（`clock_gap` / `runtime_resumed`）。
SOURCE_MAX_LENGTH = 32


class ClockGapRequest(BaseModel):
    gap_ms: int = Field(ge=0)
    detected_at_ms: int = Field(ge=0)
    source: str = Field(min_length=1, max_length=SOURCE_MAX_LENGTH)


@router.post("/clock-gap", status_code=202)
async def clock_gap(req: ClockGapRequest, request: Request) -> dict[str, Any]:
    require_host_internal(request)
    watching = stall_watch.arm_clock_gap()
    logger.info("clock gap notice: source=%s gap_ms=%d watching=%d", req.source, req.gap_ms, watching)
    return {"success": True, "data": {"watching": watching}}
