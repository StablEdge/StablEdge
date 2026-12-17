"""StablEdge Me 的云盘写入预览：Me 没有云盘写入。

导出公开树时由 export/me-strip.list 的 [replace] 换成 `drive_writing.py`；团队版的实现不进公开树。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.knowledge.drive_client import DriveClient
from app.knowledge.errors import KnowledgeError, KnowledgeErrorCode


async def drive_write_preview(client: DriveClient, thread_id: str, args: Mapping[str, Any]) -> dict[str, Any]:
    raise KnowledgeError(KnowledgeErrorCode.UNAVAILABLE, "云盘只在团队版提供")
