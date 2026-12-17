"""browser 工具整个调用失败时的回执：带失败前缀（前端工具卡据此判失败），中文原句和宿主错误码保留在后面。"""

from __future__ import annotations

import json
from unittest.mock import AsyncMock, patch

import pytest

from app.tools.browser_constants import BROWSER_FAILURE_PREFIX
from app.tools.browser_tool import _CHOICE_NONE, browser

_EDGE_PENDING = (
    "Sandbox execution failed: [EDGE_UPDATE_PENDING] Microsoft Edge 有一个未完成的更新"
    "（当前 157.0.4341.60 → 新版 158.0.4370.33），导致无法启动。"
)


@pytest.mark.asyncio
async def test_open_failure_is_prefixed_and_keeps_edge_update_code() -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_open = AsyncMock(side_effect=RuntimeError(_EDGE_PENDING))
        result = await browser.ainvoke({"action": "open", "url": "https://example.com"})

    assert result.startswith(BROWSER_FAILURE_PREFIX)
    assert "[EDGE_UPDATE_PENDING]" in result
    assert result == f"Error: 打开失败: {_EDGE_PENDING}"


_FAILURES = [
    ({"action": "screenshot"}, "browser_tool_screenshot", "浏览器截图失败: "),
    ({"action": "text", "selector": "#main"}, "browser_tool_get_text", "获取文本失败 '#main': "),
    ({"action": "tabs"}, "browser_tool_tabs", "获取标签列表失败: "),
    ({"action": "switch_tab", "tab_id": "T1"}, "browser_tool_switch_tab", "切换标签失败: "),
    ({"action": "close_tab"}, "browser_tool_close_tab", "关闭标签失败: "),
    ({"action": "close"}, "browser_tool_close", "关闭失败: "),
    (
        {"action": "set_login_sharing", "enabled": True, "reason": "r"},
        "browser_tool_login_sharing",
        "切换登录态共享失败: ",
    ),
    (
        {"action": "fill_generated_password", "domain": "a.example", "username": "u", "password_selector": "#p"},
        "browser_tool_fill_generated_password",
        "生成密码失败: ",
    ),
    ({"action": "login", "domain": "a.example"}, "browser_tool_login", "登录失败: "),
    ({"action": "navigate", "url": "https://a.example"}, "browser_tool_navigate", "导航失败: "),
    ({"action": "click", "selector": "#go"}, "browser_tool_click", "点击失败 '#go': "),
]


@pytest.mark.asyncio
@pytest.mark.parametrize(("payload", "method", "lead"), _FAILURES)
async def test_whole_call_failures_are_prefixed(payload: dict[str, object], method: str, lead: str) -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        setattr(proxy_factory.return_value, method, AsyncMock(side_effect=RuntimeError("[EDGE_UPDATE_PENDING] boom")))
        result = await browser.ainvoke(payload)

    assert result.startswith(BROWSER_FAILURE_PREFIX)
    assert result == f"{BROWSER_FAILURE_PREFIX}{lead}[EDGE_UPDATE_PENDING] boom"


@pytest.mark.asyncio
async def test_login_choice_failure_stays_a_note_on_the_successful_open() -> None:
    # 打开已成功，只是登录态没应用上：附注拼在成功回执后面，不算整个调用失败。
    answer = json.dumps({"answers": [{"question_id": "login_state", "selected": [_CHOICE_NONE]}]}, ensure_ascii=False)
    prompt = {"site": "example.com", "embedded": False, "system_edge": "unavailable"}
    with (
        patch("app.tools.browser_tool._proxy") as proxy_factory,
        patch("app.tools.browser_tool.dispatch_and_wait", AsyncMock(return_value=answer)),
    ):
        proxy = proxy_factory.return_value
        proxy.browser_tool_open = AsyncMock(return_value={"message": "opened", "login_choice": prompt})
        proxy.browser_tool_login_choice = AsyncMock(side_effect=RuntimeError("boom"))
        result = await browser.ainvoke({"action": "open", "url": "https://example.com"})

    assert not result.startswith(BROWSER_FAILURE_PREFIX)
    assert result == "opened\n登录态：应用 example.com 的登录态失败：boom"
