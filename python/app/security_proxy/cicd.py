from __future__ import annotations

from typing import Any

from app.tools.cicd_constants import CICD_DOWNLOAD_TIMEOUT_SECONDS, CICD_REQUEST_TIMEOUT_SECONDS

from .routes import _ROUTE_CICD


class CicdMixin:
    async def cicd(self, *, thread_id: str, action: str, params: dict[str, Any]) -> dict[str, Any]:
        """CI/CD 工具：宿主按对话绑定的本地项目对齐平台后执行 ``action``，返回精简 JSON（不含令牌）。"""
        timeout = CICD_DOWNLOAD_TIMEOUT_SECONDS if action == "download" else CICD_REQUEST_TIMEOUT_SECONDS
        body = {**params, "thread_id": thread_id, "action": action}
        data = await self._post_json(_ROUTE_CICD, body, timeout)
        return dict(data) if isinstance(data, dict) else {}
