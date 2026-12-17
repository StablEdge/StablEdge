"""StablEdge Me 的云知识库客户端：Me 没有云知识库，所有远端操作一律报不可用。

导出公开树时由 export/me-strip.list 的 [replace] 换成 `client.py`；团队版的实现不进公开树。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import httpx

from app.knowledge.errors import KnowledgeError, KnowledgeErrorCode

_UNAVAILABLE_DETAIL = "云知识库只在团队版提供"


def _unavailable() -> KnowledgeError:
    return KnowledgeError(KnowledgeErrorCode.UNAVAILABLE, _UNAVAILABLE_DETAIL)


class StorageClient:
    """与团队版同名同签名；每个远端方法都直接报不可用，不发任何网络请求。"""

    def __init__(self, http: httpx.AsyncClient | None = None) -> None:
        self._http = http

    async def list_folders(self) -> list[dict[str, Any]]:
        raise _unavailable()

    async def list_objects(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
        raise _unavailable()

    async def documents(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        raise _unavailable()

    async def edit_document(self, payload: Mapping[str, Any], *, expected_updated_at: str = "") -> dict[str, Any]:
        raise _unavailable()

    async def create_object(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        raise _unavailable()

    async def get_object(self, object_uuid: str) -> dict[str, Any]:
        raise _unavailable()

    async def read_original(self, object_uuid: str) -> str:
        raise _unavailable()


def page_items(data: Mapping[str, Any]) -> list[dict[str, Any]]:
    """分页结构 `{items, total, ...}` 的条目，过滤掉非对象项（与团队版相同的纯函数）。"""
    items = data.get("items") if isinstance(data, dict) else None
    return [item for item in items or [] if isinstance(item, dict)]
