"""MCP 调用进度转发（设计 §8.6）：调用期间轮询宿主 ``/secure/mcp/progress``，有新进度就发 ``mcp_tool_progress``。

- 轮询间隔即限流：同一调用两帧至少相隔 ``MCP_PROGRESS_POLL_SECONDS``，期间只取最新一条（宿主只保留最新）；
- 宿主的 ``running`` 不用于停止：调用还在审批或启动服务器时宿主尚未登记，``running`` 也是 false；
  轮询随调用结束（:func:`forward_progress` 的上下文退出）一起取消；
- 进度只给工具卡看，不进模型上下文、不进审计；轮询失败只记 debug，不影响调用。
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

from app.agent.eventbus.names import CUSTOM_EVENT_MCP_TOOL_PROGRESS
from app.mcp.constants import MCP_PROGRESS_POLL_SECONDS
from app.mcp.gateway import McpGateway
from app.mcp.progress import McpProgress

logger = logging.getLogger(__name__)

Emit = Callable[[str, dict[str, Any], Any], Awaitable[None]]

FIELD_PROGRESS = "progress"
FIELD_TOTAL = "total"
FIELD_MESSAGE = "message"


def progress_frame(event: dict[str, Any], update: McpProgress) -> dict[str, Any]:
    """``mcp_tool_progress`` 的 payload：调用标识 + progress，total / message 只在有值时带。"""
    frame: dict[str, Any] = {**event, FIELD_PROGRESS: update.progress}
    if update.total is not None:
        frame[FIELD_TOTAL] = update.total
    if update.message:
        frame[FIELD_MESSAGE] = update.message
    return frame


async def _poll(
    gateway: McpGateway,
    call_id: str,
    event: dict[str, Any],
    emit: Emit,
    config: Any,
    interval: float,
) -> None:
    after_seq = 0
    while True:
        await asyncio.sleep(interval)
        update = await gateway.progress(call_id, after_seq)
        if update is None:
            continue
        after_seq = update.seq
        await emit(CUSTOM_EVENT_MCP_TOOL_PROGRESS, progress_frame(event, update), config)


@contextlib.asynccontextmanager
async def forward_progress(
    gateway: McpGateway,
    call_id: str,
    event: dict[str, Any],
    emit: Emit,
    config: Any,
    interval: float = MCP_PROGRESS_POLL_SECONDS,
) -> AsyncIterator[None]:
    """在上下文内后台轮询进度；没有 call_id 或宿主不可用时什么也不做。"""
    if not call_id or not gateway.available:
        yield
        return
    task = asyncio.create_task(_poll(gateway, call_id, event, emit, config, interval))
    try:
        yield
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        except Exception:
            logger.debug("MCP progress forwarding failed call_id=%s", call_id, exc_info=True)
