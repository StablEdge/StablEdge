"""对话定时（宿主 ``task_sched::thread::routes``）：预览、登记、列出、删除。

调用对话由调用方按当前轮填 ``from_thread_id``（``current_thread_id``），模型传不进来；所在项目由
宿主按对话查出。业务拒绝以 HTTP 200 + ``{ok: false, error}`` 返回，不抛异常；只有鉴权失败
（401 ``SCHEDULE_SCOPE_DENIED``）与网关故障才抛（同 ``question``）。
"""

from __future__ import annotations

from typing import Any

from .routes import (
    _ROUTE_SCHEDULE_CREATE,
    _ROUTE_SCHEDULE_DELETE,
    _ROUTE_SCHEDULE_LIST,
    _ROUTE_SCHEDULE_PREVIEW,
)

_SCHEDULE_TIMEOUT_SECONDS = 15.0


def _dict(data: Any) -> dict[str, Any]:
    return dict(data) if isinstance(data, dict) else {}


class ScheduleMixin:
    async def schedule_preview(self, payload: dict[str, Any]) -> dict[str, Any]:
        """只校验与计算、不落库；成功 ``{ok: true, preview: SchedulePreview}``。"""
        return _dict(await self._post_json(_ROUTE_SCHEDULE_PREVIEW, payload, _SCHEDULE_TIMEOUT_SECONDS))

    async def schedule_create(self, payload: dict[str, Any]) -> dict[str, Any]:
        """用户在确认卡上批准后登记；成功 ``{ok: true, schedule: ThreadScheduleDto}``。"""
        return _dict(await self._post_json(_ROUTE_SCHEDULE_CREATE, payload, _SCHEDULE_TIMEOUT_SECONDS))

    async def schedule_list(self, payload: dict[str, Any]) -> dict[str, Any]:
        """``scope`` 取 ``thread`` / ``all``；成功 ``{ok: true, items: [ThreadScheduleDto]}``。"""
        return _dict(await self._post_json(_ROUTE_SCHEDULE_LIST, payload, _SCHEDULE_TIMEOUT_SECONDS))

    async def schedule_delete(self, payload: dict[str, Any]) -> dict[str, Any]:
        """只删调用对话名下的项；成功 ``{ok: true, deleted: bool}``，别的对话的项 ``SCHEDULE_NOT_FOUND``。"""
        return _dict(await self._post_json(_ROUTE_SCHEDULE_DELETE, payload, _SCHEDULE_TIMEOUT_SECONDS))
