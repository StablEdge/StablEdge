from __future__ import annotations

from typing import Any

from app.tools.theme_constants import (
    THEME_CURRENT_ROUTE,
    THEME_CURRENT_TIMEOUT_SECONDS,
    THEME_OPEN_PREVIEW_ROUTE,
    THEME_OPEN_PREVIEW_TIMEOUT_SECONDS,
    THEME_PACK_ROUTE,
    THEME_PACK_TIMEOUT_SECONDS,
)


class ThemeMixin:
    """`/secure/theme/*`：三条都不改用户当前主题（见 routes/theme.rs）。"""

    async def theme_current(self) -> dict[str, Any]:
        data = await self._post_json(THEME_CURRENT_ROUTE, {}, THEME_CURRENT_TIMEOUT_SECONDS)
        return dict(data) if isinstance(data, dict) else {}

    async def theme_pack(self, source_dir: str, output_path: str) -> dict[str, Any]:
        payload = {"source_dir": source_dir, "output_path": output_path}
        data = await self._post_json(THEME_PACK_ROUTE, payload, THEME_PACK_TIMEOUT_SECONDS)
        return dict(data) if isinstance(data, dict) else {}

    async def theme_open_preview(self, path: str) -> dict[str, Any]:
        data = await self._post_json(THEME_OPEN_PREVIEW_ROUTE, {"path": path}, THEME_OPEN_PREVIEW_TIMEOUT_SECONDS)
        return dict(data) if isinstance(data, dict) else {}
