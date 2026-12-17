from __future__ import annotations

from typing import Any

from app.knowledge.drive_write_constants import (
    DRIVE_UPLOAD_STAT_TIMEOUT_SECONDS,
    DRIVE_UPLOAD_TIMEOUT_SECONDS,
    ROUTE_CLOUD_DRIVE_UPLOAD,
    UPLOAD_MODE_STAT,
)


class CloudDriveUploadMixin:
    async def cloud_drive_upload(
        self,
        *,
        thread_id: str,
        path: str,
        mode: str,
        parent_uuid: str | None = None,
        object_uuid: str | None = None,
    ) -> dict[str, Any]:
        """云盘上传 / 替换 / 预览取大小：宿主按对话工作区校验 ``path`` 后自己读文件、分片上传。

        字节与凭据都不经 sidecar；返回 ``{path, fileName, sizeBytes, object?, deduplicated?}``。
        网关错误按 ``httpx.HTTPStatusError`` 抛出，由调用方映射成 ``KnowledgeError``。
        """
        timeout = DRIVE_UPLOAD_STAT_TIMEOUT_SECONDS if mode == UPLOAD_MODE_STAT else DRIVE_UPLOAD_TIMEOUT_SECONDS
        body: dict[str, Any] = {"thread_id": thread_id, "path": path, "mode": mode}
        if parent_uuid:
            body["parent_uuid"] = parent_uuid
        if object_uuid:
            body["object_uuid"] = object_uuid
        data = await self._post_json(ROUTE_CLOUD_DRIVE_UPLOAD, body, timeout)  # type: ignore[attr-defined]
        return dict(data) if isinstance(data, dict) else {}
