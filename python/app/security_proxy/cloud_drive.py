"""`/secure/cloud-drive/*`：云盘与工作区之间的传输（宿主用凭据租约访问 Storage，sidecar 不拿令牌）。

B 部分的 ``cloud_drive_upload`` 加在本类里，路由常量加在 ``routes.py``。
"""

from __future__ import annotations

from typing import Any

from .routes import _ROUTE_CLOUD_DRIVE_DOWNLOAD

#: 宿主流式下载最长可能几分钟（单文件上限 200 MiB）。
CLOUD_DRIVE_DOWNLOAD_TIMEOUT_SECONDS = 600.0


class CloudDriveMixin:
    async def cloud_drive_download(self, *, object_uuid: str, path: str | None, thread_id: str) -> dict[str, Any]:
        """下载到工作区；返回 ``{path, fileName, sizeBytes}``。越界路径由网关以 403 拒绝。"""
        payload: dict[str, Any] = {"object_uuid": object_uuid, "path": path, "thread_id": thread_id}
        data = await self._post_json(  # type: ignore[attr-defined]
            _ROUTE_CLOUD_DRIVE_DOWNLOAD, payload, CLOUD_DRIVE_DOWNLOAD_TIMEOUT_SECONDS
        )
        return dict(data) if isinstance(data, dict) else {}
