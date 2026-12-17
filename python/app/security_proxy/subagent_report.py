from __future__ import annotations

from typing import Any

from app.agent.subagent_runtime.constants import (
    SUBAGENT_IDLE_ROUTE,
    SUBAGENT_IDLE_TIMEOUT_SECONDS,
    SUBAGENT_REPORT_DELETE_ROUTE,
    SUBAGENT_REPORT_SAVE_ROUTE,
    SUBAGENT_REPORT_WRITE_ROUTE,
    SUBAGENT_REPORT_WRITE_TIMEOUT_SECONDS,
)


class SubagentReportMixin:
    async def subagent_report_write(self, *, thread_id: str, worker_id: str, content: str, mode: str) -> dict[str, Any]:
        """追加或覆盖研究子代理的报告；返回宿主算出的 ``path`` 与写入后的总字节数 ``bytes``。"""
        data = await self._post_json(
            SUBAGENT_REPORT_WRITE_ROUTE,
            {"thread_id": thread_id, "worker_id": worker_id, "content": content, "mode": mode},
            SUBAGENT_REPORT_WRITE_TIMEOUT_SECONDS,
        )
        return dict(data) if isinstance(data, dict) else {}

    async def subagent_report_delete(self, *, thread_id: str, worker_id: str) -> bool:
        """删掉研究子代理的报告；返回删前文件是否存在。"""
        data = await self._post_json(
            SUBAGENT_REPORT_DELETE_ROUTE,
            {"thread_id": thread_id, "worker_id": worker_id},
            SUBAGENT_REPORT_WRITE_TIMEOUT_SECONDS,
        )
        return bool(data.get("deleted")) if isinstance(data, dict) else False

    async def subagent_report_save(self, *, thread_id: str, worker_id: str) -> dict[str, Any]:
        """把本对话的一份报告存入项目；返回 ``path``（绝对路径）与 ``relative_path``（相对项目根）。"""
        data = await self._post_json(
            SUBAGENT_REPORT_SAVE_ROUTE,
            {"thread_id": thread_id, "worker_id": worker_id},
            SUBAGENT_REPORT_WRITE_TIMEOUT_SECONDS,
        )
        return dict(data) if isinstance(data, dict) else {}

    async def subagent_idle(self, payload: dict[str, Any]) -> dict[str, Any]:
        """空闲子代理实例的 save / list / get / delete（宿主 ``routes::subagent_idle``）。"""
        data = await self._post_json(SUBAGENT_IDLE_ROUTE, payload, SUBAGENT_IDLE_TIMEOUT_SECONDS)
        return dict(data) if isinstance(data, dict) else {}
