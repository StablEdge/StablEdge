from __future__ import annotations

from typing import Any

import httpx

from app.tools.memory_constants import (
    MEMORY_APPROVAL_FIELD,
    MEMORY_EXPECTED_REVISION_FIELD,
    MEMORY_READ_TIMEOUT_S,
    MEMORY_ROUTE_APPEND,
    MEMORY_ROUTE_DUPLICATE,
    MEMORY_ROUTE_FORGET,
    MEMORY_ROUTE_GET,
    MEMORY_ROUTE_READ,
    MEMORY_ROUTE_SEARCH,
    MEMORY_ROUTE_UPDATE,
    MEMORY_WRITE_TIMEOUT_S,
    THREAD_MEMORY_ROUTE_APPEND,
    THREAD_MEMORY_ROUTE_FORGET,
    THREAD_MEMORY_ROUTE_LIST,
    THREAD_MEMORY_ROUTE_UPDATE,
)
from app.tools.memory_error_constants import MEMORY_HOST_TIMEOUT


def _optional(**fields: str | None) -> dict[str, str]:
    """缺省字段不发送：Rust 按缺省计入审批哈希（空串），与 Python 侧一致。"""
    return {key: value for key, value in fields.items() if value is not None}


class MemoryMixin:
    async def _memory_post(self, route: str, payload: dict[str, Any], timeout: float) -> Any:
        """宿主请求超时转成带码的错误 `MEMORY_HOST_TIMEOUT`（Q-286），由工具层收敛成回执。"""
        try:
            return await self._post_json(route, payload, timeout)  # type: ignore[attr-defined]
        except httpx.TimeoutException as error:
            raise RuntimeError(f"{MEMORY_HOST_TIMEOUT}: {route} timed out after {timeout:g}s") from error

    async def memory_read(self, scope: str, thread_id: str) -> dict[str, Any]:
        """返回 ``{deep, experience_catalog, experience_total}``。"""
        data = await self._memory_post(
            MEMORY_ROUTE_READ, {"scope": scope, "thread_id": thread_id}, MEMORY_READ_TIMEOUT_S
        )
        return dict(data) if isinstance(data, dict) else {}

    async def memory_duplicate(
        self,
        scope: str,
        thread_id: str,
        text: str,
        *,
        kind: str | None = None,
        title: str | None = None,
    ) -> dict[str, Any]:
        """返回 ``{norm_hash, workspace_uuid, duplicate}``；``duplicate`` 为空或 ``{id, revision, match, ...}``。"""
        data = await self._memory_post(
            MEMORY_ROUTE_DUPLICATE,
            {"scope": scope, "thread_id": thread_id, "text": text, **_optional(kind=kind, title=title)},
            MEMORY_READ_TIMEOUT_S,
        )
        return dict(data) if isinstance(data, dict) else {}

    async def memory_append(
        self,
        scope: str,
        text: str,
        thread_id: str,
        tags: list[str] | None = None,
        approval: dict[str, str | int] | None = None,
        *,
        kind: str | None = None,
        title: str | None = None,
    ) -> dict[str, Any]:
        """返回 ``{success, entry, revision, duplicate, duplicate_of?, similar_to?}``。"""
        return await self._memory_post(
            MEMORY_ROUTE_APPEND,
            {
                "scope": scope,
                "text": text,
                "tags": tags or [],
                "thread_id": thread_id,
                **_optional(kind=kind, title=title),
                MEMORY_APPROVAL_FIELD: approval,
            },
            MEMORY_WRITE_TIMEOUT_S,
        )

    async def memory_search(
        self,
        scope: str,
        query: str,
        thread_id: str,
        limit: int = 10,
        tags: list[str] | None = None,
        kind: str | None = None,
    ) -> list[dict[str, Any]]:
        return await self._memory_post(
            MEMORY_ROUTE_SEARCH,
            {
                "scope": scope,
                "query": query,
                "limit": limit,
                "tags": tags or [],
                "thread_id": thread_id,
                **_optional(kind=kind),
            },
            MEMORY_READ_TIMEOUT_S,
        )

    async def memory_get(self, memory_id: str, thread_id: str) -> dict[str, Any] | None:
        return await self._memory_post(
            MEMORY_ROUTE_GET, {"id": memory_id, "thread_id": thread_id}, MEMORY_READ_TIMEOUT_S
        )

    async def memory_update(
        self,
        memory_id: str,
        text: str,
        thread_id: str,
        expected_revision: int,
        tags: list[str] | None = None,
        approval: dict[str, str | int] | None = None,
        *,
        kind: str | None = None,
        title: str | None = None,
    ) -> dict[str, Any] | None:
        """返回更新后的条目（带 ``revision``；内容与现状相同时另带 ``unchanged: true``），没找到为 None。"""
        return await self._memory_post(
            MEMORY_ROUTE_UPDATE,
            {
                "id": memory_id,
                "text": text,
                "tags": tags or [],
                "thread_id": thread_id,
                **_optional(kind=kind, title=title),
                MEMORY_EXPECTED_REVISION_FIELD: expected_revision,
                MEMORY_APPROVAL_FIELD: approval,
            },
            MEMORY_WRITE_TIMEOUT_S,
        )

    async def memory_forget(
        self,
        memory_id: str,
        thread_id: str,
        expected_revision: int,
        approval: dict[str, str | int] | None = None,
    ) -> dict[str, Any]:
        """返回 ``{success, revision, entry?}``；``entry`` 只含被删条目的 id / scope / kind / title。"""
        data = await self._memory_post(
            MEMORY_ROUTE_FORGET,
            {
                "id": memory_id,
                "thread_id": thread_id,
                MEMORY_EXPECTED_REVISION_FIELD: expected_revision,
                MEMORY_APPROVAL_FIELD: approval,
            },
            MEMORY_WRITE_TIMEOUT_S,
        )
        return dict(data) if isinstance(data, dict) else {}

    # 会话级记忆：只作用于 thread_id 这一个对话，宿主不要求审批回执；写入同样进宿主单写队列。
    async def thread_memory_list(self, thread_id: str) -> list[dict[str, Any]]:
        data = await self._memory_post(THREAD_MEMORY_ROUTE_LIST, {"thread_id": thread_id}, MEMORY_READ_TIMEOUT_S)
        entries = data.get("entries") if isinstance(data, dict) else None
        return [dict(entry) for entry in entries or [] if isinstance(entry, dict)]

    async def thread_memory_append(self, thread_id: str, text: str) -> dict[str, Any]:
        """返回 ``{success, entry}``。"""
        data = await self._memory_post(
            THREAD_MEMORY_ROUTE_APPEND, {"thread_id": thread_id, "text": text}, MEMORY_WRITE_TIMEOUT_S
        )
        return dict(data) if isinstance(data, dict) else {}

    async def thread_memory_update(
        self, thread_id: str, memory_id: str, text: str, expected_revision: int
    ) -> dict[str, Any] | None:
        """返回更新后的条目；没找到时返回 ``None``。"""
        data = await self._memory_post(
            THREAD_MEMORY_ROUTE_UPDATE,
            {
                "thread_id": thread_id,
                "id": memory_id,
                "text": text,
                MEMORY_EXPECTED_REVISION_FIELD: expected_revision,
            },
            MEMORY_WRITE_TIMEOUT_S,
        )
        return dict(data) if isinstance(data, dict) else None

    async def thread_memory_forget(self, thread_id: str, memory_id: str, expected_revision: int) -> dict[str, Any]:
        """返回 ``{success, entry?}``。"""
        data = await self._memory_post(
            THREAD_MEMORY_ROUTE_FORGET,
            {"thread_id": thread_id, "id": memory_id, MEMORY_EXPECTED_REVISION_FIELD: expected_revision},
            MEMORY_WRITE_TIMEOUT_S,
        )
        return dict(data) if isinstance(data, dict) else {}
