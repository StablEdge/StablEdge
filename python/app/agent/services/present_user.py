"""本轮有没有在场用户能点确认卡（D12b 从 ``share_tool`` 挪出的中性判定，转发工具、任务收件箱、同事权限上限共用）。"""

from __future__ import annotations

from typing import Any

from app.agent.services.mode_policy import is_remote_surface
from app.agent.services.unattended_policy import current_unattended, is_unattended_metadata

METADATA_SURFACE = "surface"
METADATA_TASK_BUILDER = "task_builder"


def needs_present_user(metadata: dict[str, Any]) -> bool:
    """没有在场用户能确认卡片：无人值守（远程渠道与任务中心都带）、远程面、任务画布。"""
    return bool(
        current_unattended.get()
        or is_unattended_metadata(metadata)
        or is_remote_surface(str(metadata.get(METADATA_SURFACE) or ""))
        or metadata.get(METADATA_TASK_BUILDER)
    )
