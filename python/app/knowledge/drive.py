"""StablEdge Me 的云盘动作分发：Me 没有云盘动作。

导出公开树时由 export/me-strip.list 的 [replace] 换成 `drive.py`；团队版的实现不进公开树。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.knowledge.drive_client import DriveClient
from app.knowledge.errors import KnowledgeError, KnowledgeErrorCode


def is_drive_action(action: str) -> bool:
    return False


async def run_drive_action(client: DriveClient, action: str, thread_id: str, args: Mapping[str, Any]) -> str:
    raise KnowledgeError(KnowledgeErrorCode.UNAVAILABLE, "云盘只在团队版提供")
