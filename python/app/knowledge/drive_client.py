"""StablEdge Me 的云盘客户端：Me 没有云盘，构造可以，任何远端操作都报不可用。

导出公开树时由 export/me-strip.list 的 [replace] 换成 `drive_client.py`；团队版的实现不进公开树。
"""

from __future__ import annotations

from typing import Any

from app.knowledge.client import StorageClient
from app.knowledge.errors import KnowledgeError, KnowledgeErrorCode


class DriveClient:
    """与团队版同名；属性访问到的任何远端方法都报不可用。"""

    def __init__(self, storage: StorageClient | None = None) -> None:
        self._storage = storage or StorageClient()

    @property
    def storage(self) -> StorageClient:
        return self._storage

    def __getattr__(self, name: str) -> Any:
        async def _unavailable(*_args: Any, **_kwargs: Any) -> Any:
            raise KnowledgeError(KnowledgeErrorCode.UNAVAILABLE, "云盘只在团队版提供")

        return _unavailable
