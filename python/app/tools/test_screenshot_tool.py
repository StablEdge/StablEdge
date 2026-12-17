"""多屏截图工具的参数与回执契约。"""

from __future__ import annotations

from unittest import mock

import pytest

from app.runtime.context import current_thread_id
from app.tools import screenshot_tool


class _Proxy:
    def __init__(self) -> None:
        self.calls: list[tuple[str | None, int | None]] = []

    async def capture_screenshot(
        self,
        thread_id: str | None = None,
        monitor_index: int | None = None,
    ) -> dict[str, object]:
        self.calls.append((thread_id, monitor_index))
        return {
            "monitor_count": 2,
            "path": "D:/in/screen-0.png",
            "file_name": "screen-0.png",
            "file_size": 10,
            "screenshots": [
                {
                    "monitor_index": 0,
                    "path": "D:/in/screen-0.png",
                    "file_name": "screen-0.png",
                    "file_size": 10,
                },
                {
                    "monitor_index": 1,
                    "path": "D:/in/screen-1.png",
                    "file_name": "screen-1.png",
                    "file_size": 20,
                },
            ],
        }


@pytest.mark.asyncio
async def test_default_captures_all_monitors_and_returns_every_path() -> None:
    proxy = _Proxy()
    token = current_thread_id.set("thread-1")
    try:
        with mock.patch.object(screenshot_tool, "_proxy", return_value=proxy):
            result = await screenshot_tool.take_screenshot.ainvoke({})
    finally:
        current_thread_id.reset(token)

    # None 是 wire 上“全部显示器”的语义；兜底成 0 就会复发只看主屏的问题。
    assert proxy.calls == [("thread-1", None)]
    assert "2/2 块显示器" in result
    assert "D:/in/screen-0.png" in result
    assert "D:/in/screen-1.png" in result
    assert "逐张查看" in result


@pytest.mark.asyncio
async def test_an_explicit_monitor_still_selects_one_screen() -> None:
    proxy = _Proxy()
    token = current_thread_id.set("thread-2")
    try:
        with mock.patch.object(screenshot_tool, "_proxy", return_value=proxy):
            await screenshot_tool.take_screenshot.ainvoke({"monitor": 1})
    finally:
        current_thread_id.reset(token)

    assert proxy.calls == [("thread-2", 1)]
