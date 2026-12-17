"""browser 工具的 scroll：参数模型、转发给宿主的字段、成功文案、失败透传（agent / user 两种目标同一套参数）。"""

from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest
from pydantic import ValidationError

from app.security_proxy.errors import BrowserToolError
from app.tools.browser_tool import BrowserInput, browser


def test_scroll_schema_branch_matches_host_request() -> None:
    from app.primitives.function_calling import convert_to_tool_schema

    parameters = convert_to_tool_schema(browser)["function"]["parameters"]
    branch = next(b for b in parameters["oneOf"] if b["properties"]["action"]["const"] == "scroll")
    assert set(branch["properties"]) == {"action", "direction", "amount", "selector", "tab_id", "target"}
    assert branch["required"] == ["action"]


def test_scroll_action_validates_direction_and_amount() -> None:
    ok = BrowserInput.model_validate({"action": "scroll", "direction": "down", "amount": 300}).root
    assert ok.model_dump(exclude_none=True) == {
        "action": "scroll",
        "direction": "down",
        "amount": 300,
        "target": "agent",
    }
    for bad in (
        {"action": "scroll", "direction": "sideways"},
        {"action": "scroll", "direction": "down", "amount": 0},
        {"action": "scroll", "direction": "down", "unknown": 1},
    ):
        with pytest.raises(ValidationError):
            BrowserInput.model_validate(bad)


@pytest.mark.asyncio
@pytest.mark.parametrize("target", ["agent", "user"])
async def test_scroll_forwards_only_given_fields(target: str) -> None:
    host = {"message": "已滚动（用户标签 b1，当前页面 https://a.example/）", "text": "页面已滚到 x=0, y=720"}
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_scroll = AsyncMock(return_value=host)
        result = await browser.ainvoke({"action": "scroll", "direction": "down", "target": target})

    expected = {"target": "user"} if target == "user" else {}
    proxy_factory.return_value.browser_tool_scroll.assert_awaited_once_with(
        thread_id="default", direction="down", **expected
    )
    assert result == f"{host['message']}\n{host['text']}"


@pytest.mark.asyncio
async def test_scroll_selector_into_view_on_agent_tab() -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_scroll = AsyncMock(
            return_value={"message": "已滚动: 已把元素滚到视口中央"}
        )
        result = await browser.ainvoke({"action": "scroll", "selector": "#more", "tab_id": "t2"})

    proxy_factory.return_value.browser_tool_scroll.assert_awaited_once_with(
        thread_id="default", selector="#more", tab_id="t2"
    )
    assert result == "已滚动: 已把元素滚到视口中央"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "code", ["BROWSER_USER_ELEMENT_NOT_FOUND", "USER_TOOK_OVER", "PAGE_CHANGED", "BROWSER_USER_TAB_READONLY_SURFACE"]
)
async def test_user_scroll_errors_pass_through_unchanged(code: str) -> None:
    host_error = f"{code}: 说明"
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_scroll = AsyncMock(side_effect=BrowserToolError(host_error))
        result = await browser.ainvoke({"action": "scroll", "selector": "#x", "target": "user"})

    assert result == host_error


@pytest.mark.asyncio
async def test_agent_scroll_failure_keeps_prefix() -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_scroll = AsyncMock(
            side_effect=RuntimeError("页面上没有匹配 `#x` 的元素")
        )
        result = await browser.ainvoke({"action": "scroll", "selector": "#x"})

    assert result == "Error: 滚动失败: 页面上没有匹配 `#x` 的元素"


@pytest.mark.asyncio
async def test_proxy_scroll_payload_skips_unset_fields() -> None:
    from app.security_proxy import RustSecurityProxy

    proxy = RustSecurityProxy("http://127.0.0.1:1")
    with patch.object(proxy, "_browser_tool_call", AsyncMock(return_value={"message": "ok"})) as call:
        await proxy.browser_tool_scroll(thread_id="t1", direction="bottom", target="user")

    route, payload = call.await_args.args
    assert route == "/secure/browser_tool/scroll"
    assert {k: payload[k] for k in ("thread_id", "direction", "target")} == {
        "thread_id": "t1",
        "direction": "bottom",
        "target": "user",
    }
    assert "amount" not in payload and "selector" not in payload and "tab_id" not in payload
