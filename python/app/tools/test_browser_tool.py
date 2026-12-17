import json
from unittest.mock import AsyncMock, patch

import pytest
from pydantic import ValidationError

from app.primitives.function_calling import convert_to_tool_schema
from app.tools.browser_tool import (
    _CHOICE_EMBEDDED,
    _CHOICE_NONE,
    _CHOICE_SYSTEM_EDGE_LOCKED,
    ALL_BROWSER_TOOLS,
    browser,
)
from app.tools.test_tool_schema_audit import EXPECTED_DOMAIN_ACTIONS


def _action_branches() -> dict[str, dict]:
    parameters = convert_to_tool_schema(browser)["function"]["parameters"]
    branches = {}
    for branch in parameters["oneOf"]:
        action = branch["properties"]["action"]["const"]
        branches[action] = branch
    return branches


def test_browser_exports_one_discriminated_tool() -> None:
    assert ALL_BROWSER_TOOLS == [browser]
    assert browser.name == "browser"

    parameters = convert_to_tool_schema(browser)["function"]["parameters"]
    assert parameters["discriminator"]["propertyName"] == "action"
    branches = _action_branches()
    # 动作全集只在 schema 审计里写一份，这里按同一份精确比对。
    assert set(branches) == EXPECTED_DOMAIN_ACTIONS["browser"]
    assert set(branches["open"]["properties"]) == {"action", "url", "new_tab", "keep_alive"}
    assert "headless" not in branches["open"]["properties"]
    # 读动作和可作用于用户标签的写动作带 target；标签 / 会话管理与登录动作没有该字段。
    assert set(branches["navigate"]["properties"]) == {"action", "url", "target"}
    assert set(branches["click"]["properties"]) == {"action", "selector", "tab_id", "target"}
    assert set(branches["type"]["properties"]) == {"action", "selector", "text", "tab_id", "target"}
    assert set(branches["press_key"]["properties"]) == {"action", "key", "tab_id", "target"}
    assert set(branches["text"]["properties"]) == {"action", "selector", "tab_id", "target"}
    assert set(branches["js"]["properties"]) == {"action", "script", "tab_id", "target"}
    for action in ("navigate", "click", "type", "press_key", "js", "scroll"):
        assert branches[action]["properties"]["target"]["enum"] == ["agent", "user"]
        assert branches[action]["properties"]["target"]["default"] == "agent"
    assert set(branches["screenshot"]["properties"]) == {"action", "tab_id", "target"}
    assert branches["text"]["properties"]["target"]["enum"] == ["agent", "user"]
    assert branches["text"]["properties"]["target"]["default"] == "agent"
    assert set(branches["tabs"]["properties"]) == {"action"}
    assert set(branches["switch_tab"]["properties"]) == {"action", "tab_id"}
    assert set(branches["close_tab"]["properties"]) == {"action", "tab_id"}
    assert set(branches["close"]["properties"]) == {"action"}
    assert set(branches["set_login_sharing"]["properties"]) == {"action", "enabled", "reason"}
    assert set(branches["login"]["properties"]) == {"action", "domain", "username", "submit", "tab_id"}
    assert set(branches["fill_generated_password"]["properties"]) == {
        "action",
        "domain",
        "username",
        "password_selector",
        "confirm_selector",
        "tab_id",
    }
    assert all(branch["additionalProperties"] is False for branch in branches.values())


@pytest.mark.asyncio
async def test_browser_dispatches_open_with_thread_context() -> None:
    with (
        patch("app.tools.browser_tool._tid", return_value="thread-7"),
        patch("app.tools.browser_tool._proxy") as proxy_factory,
    ):
        proxy_factory.return_value.browser_tool_open = AsyncMock(return_value={"message": "opened"})
        result = await browser.ainvoke({"action": "open", "url": "https://example.com"})

    assert result == "opened"
    proxy_factory.return_value.browser_tool_open.assert_awaited_once_with(
        thread_id="thread-7", url="https://example.com"
    )


@pytest.mark.asyncio
async def test_browser_open_new_tab_forwards_flag() -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_open = AsyncMock(return_value={"message": "opened", "tab_id": "T2"})
        await browser.ainvoke({"action": "open", "url": "https://example.com", "new_tab": True})

    proxy_factory.return_value.browser_tool_open.assert_awaited_once_with(
        thread_id="default", url="https://example.com", new_tab=True
    )


_PROMPT = {"site": "example.com", "embedded": True, "system_edge": "locked"}


@pytest.mark.asyncio
async def test_open_asks_for_login_state_and_applies_the_choice() -> None:
    answer = json.dumps(
        {"answers": [{"question_id": "login_state", "selected": [_CHOICE_SYSTEM_EDGE_LOCKED]}]},
        ensure_ascii=False,
    )
    with (
        patch("app.tools.browser_tool._tid", return_value="t1"),
        patch("app.tools.browser_tool._proxy") as proxy_factory,
        patch("app.tools.browser_tool.dispatch_and_wait", AsyncMock(return_value=answer)) as ask,
    ):
        proxy = proxy_factory.return_value
        proxy.browser_tool_open = AsyncMock(return_value={"message": "opened", "login_choice": _PROMPT})
        proxy.browser_tool_login_choice = AsyncMock(return_value={"message": "已记住"})
        result = await browser.ainvoke({"action": "open", "url": "https://example.com"})

    labels = [o["label"] for o in ask.await_args.args[1][0]["options"]]
    assert labels == [_CHOICE_EMBEDDED, _CHOICE_SYSTEM_EDGE_LOCKED, _CHOICE_NONE]
    assert "仅旧版 Edge Cookie 可用" in _CHOICE_SYSTEM_EDGE_LOCKED
    proxy.browser_tool_login_choice.assert_awaited_once_with(thread_id="t1", choice="system_edge")
    assert result == "opened\n登录态：已记住"


@pytest.mark.asyncio
async def test_unanswered_login_question_continues_logged_out_without_remembering() -> None:
    with (
        patch("app.tools.browser_tool._proxy") as proxy_factory,
        patch("app.tools.browser_tool.dispatch_and_wait", AsyncMock(return_value=None)),
    ):
        proxy = proxy_factory.return_value
        proxy.browser_tool_navigate = AsyncMock(return_value={"message": "navigated", "login_choice": _PROMPT})
        proxy.browser_tool_login_choice = AsyncMock()
        result = await browser.ainvoke({"action": "navigate", "url": "https://example.com"})

    proxy.browser_tool_login_choice.assert_not_awaited()
    assert "未登录" in result


@pytest.mark.asyncio
async def test_unattended_run_never_shows_the_login_question() -> None:
    from app.agent.services.unattended_policy import current_unattended

    token = current_unattended.set(True)
    try:
        with (
            patch("app.tools.browser_tool._proxy") as proxy_factory,
            patch("app.tools.browser_tool.dispatch_and_wait", AsyncMock()) as ask,
        ):
            proxy_factory.return_value.browser_tool_open = AsyncMock(
                return_value={"message": "opened", "login_choice": _PROMPT}
            )
            result = await browser.ainvoke({"action": "open", "url": "https://example.com"})
    finally:
        current_unattended.reset(token)

    ask.assert_not_awaited()
    assert "无人值守" in result


@pytest.mark.asyncio
async def test_browser_rejects_removed_headless_field() -> None:
    with pytest.raises(ValidationError, match="headless"):
        await browser.ainvoke({"action": "open", "url": "https://example.com", "headless": True})


@pytest.mark.asyncio
async def test_browser_dispatches_type() -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_type = AsyncMock(return_value={"message": "typed"})
        result = await browser.ainvoke({"action": "type", "selector": "#query", "text": "stable edge"})

    assert result == "typed"
    proxy_factory.return_value.browser_tool_type.assert_awaited_once_with(
        thread_id="default", selector="#query", text="stable edge"
    )


@pytest.mark.asyncio
async def test_browser_forwards_explicit_tab_id() -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_get_text = AsyncMock(return_value={"text": "hi"})
        result = await browser.ainvoke({"action": "text", "selector": "body", "tab_id": "T9"})

    assert result == "hi"
    proxy_factory.return_value.browser_tool_get_text.assert_awaited_once_with(
        thread_id="default", selector="body", tab_id="T9"
    )


@pytest.mark.asyncio
async def test_browser_text_target_user_forwards_and_renders_page_header() -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_get_text = AsyncMock(
            return_value={
                "text": "hello",
                "url": "https://docs.example/page",
                "title": "Docs",
                "target": "user",
            }
        )
        result = await browser.ainvoke({"action": "text", "target": "user"})

    proxy_factory.return_value.browser_tool_get_text.assert_awaited_once_with(
        thread_id="default", selector="body", target="user"
    )
    assert result.startswith("【用户当前页面（只读）】Docs\nhttps://docs.example/page")
    assert result.endswith("hello")


@pytest.mark.asyncio
async def test_browser_text_default_target_is_agent_and_not_forwarded() -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_get_text = AsyncMock(return_value={"text": "hi"})
        result = await browser.ainvoke({"action": "text", "target": "agent"})

    assert result == "hi"
    proxy_factory.return_value.browser_tool_get_text.assert_awaited_once_with(thread_id="default", selector="body")


@pytest.mark.asyncio
async def test_browser_screenshot_target_user_forwards() -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_screenshot = AsyncMock(
            return_value={"file_name": "browser-1.png", "path": "C:/out/browser-1.png", "file_size": 10}
        )
        result = await browser.ainvoke({"action": "screenshot", "target": "user"})

    proxy_factory.return_value.browser_tool_screenshot.assert_awaited_once_with(thread_id="default", target="user")
    assert result.startswith("用户当前页面截图已保存")


@pytest.mark.asyncio
async def test_browser_text_target_user_system_browser_surface_is_named() -> None:
    # 岛形态：宿主读的是用户自己的系统浏览器窗口，结果头部点名浏览器，让 agent 措辞准确。
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_get_text = AsyncMock(
            return_value={
                "text": "visible text",
                "url": "https://example.com",
                "title": "Example Domain",
                "target": "user",
                "surface": "system_browser",
                "browser": "Microsoft Edge",
            }
        )
        result = await browser.ainvoke({"action": "text", "target": "user"})

    assert result.startswith("【用户当前页面（只读）（Microsoft Edge 窗口）】Example Domain\nhttps://example.com")


@pytest.mark.asyncio
async def test_browser_screenshot_target_user_system_browser_surface_is_named() -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_screenshot = AsyncMock(
            return_value={
                "file_name": "browser-2.png",
                "path": "C:/out/browser-2.png",
                "file_size": 10,
                "surface": "system_browser",
                "browser": "Google Chrome",
            }
        )
        result = await browser.ainvoke({"action": "screenshot", "target": "user"})

    assert result.startswith("用户当前页面截图（Google Chrome 窗口）已保存")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "payload",
    [
        {"action": "tabs", "target": "user"},
        {"action": "close", "target": "user"},
        {"action": "close_tab", "target": "user"},
        {"action": "switch_tab", "tab_id": "T1", "target": "user"},
        {"action": "open", "url": "https://a.example", "target": "user"},
        {"action": "login", "domain": "a.example", "target": "user"},
    ],
)
async def test_management_and_login_actions_reject_target_field(payload: dict[str, object]) -> None:
    with pytest.raises(ValidationError, match="target"):
        await browser.ainvoke(payload)


_USER_WRITES = [
    (
        {"action": "click", "selector": "#go", "target": "user"},
        "browser_tool_click",
        {"selector": "#go"},
    ),
    (
        {"action": "type", "selector": "#q", "text": "x", "target": "user"},
        "browser_tool_type",
        {"selector": "#q", "text": "x"},
    ),
    (
        {"action": "js", "script": "1", "target": "user"},
        "browser_tool_execute_js",
        {"script": "1"},
    ),
    (
        {"action": "navigate", "url": "https://a.example", "target": "user"},
        "browser_tool_navigate",
        {"url": "https://a.example"},
    ),
    (
        {"action": "press_key", "key": "Enter", "target": "user"},
        "browser_tool_press_key",
        {"key": "Enter"},
    ),
]


@pytest.mark.asyncio
@pytest.mark.parametrize(("payload", "method", "fields"), _USER_WRITES)
async def test_user_write_actions_forward_target(payload: dict[str, object], method: str, fields: dict) -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        setattr(proxy_factory.return_value, method, AsyncMock(return_value={"message": "done on tab T1"}))
        result = await browser.ainvoke(payload)

    getattr(proxy_factory.return_value, method).assert_awaited_once_with(thread_id="default", target="user", **fields)
    assert result.startswith("done on tab T1")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "code",
    [
        "USER_TOOK_OVER",
        "AGENT_STOPPED_BY_USER",
        "PAGE_CHANGED",
        "BROWSER_USER_TAB_READONLY_SURFACE",
        "BROWSER_USER_ELEMENT_NOT_FOUND",
        "BROWSER_USER_TAB_EXTERNAL_DENIED",
    ],
)
@pytest.mark.parametrize(("payload", "method", "fields"), _USER_WRITES)
async def test_user_write_errors_pass_through_unchanged(
    payload: dict[str, object], method: str, fields: dict, code: str
) -> None:
    from app.security_proxy.errors import BrowserToolError

    host_error = f"{code}: 说明"
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        setattr(proxy_factory.return_value, method, AsyncMock(side_effect=BrowserToolError(host_error)))
        result = await browser.ainvoke(payload)

    assert result == host_error


@pytest.mark.asyncio
async def test_agent_press_key_keeps_prefixed_errors_and_omits_target() -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_press_key = AsyncMock(side_effect=RuntimeError("boom"))
        result = await browser.ainvoke({"action": "press_key", "key": "Tab"})

    proxy_factory.return_value.browser_tool_press_key.assert_awaited_once_with(thread_id="default", key="Tab")
    assert result == "Error: 按键失败 'Tab': boom"


@pytest.mark.asyncio
async def test_user_js_result_keeps_host_message_and_text() -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_execute_js = AsyncMock(
            return_value={"message": "已在用户标签 T1 执行脚本", "text": "***"}
        )
        result = await browser.ainvoke({"action": "js", "script": "1", "target": "user"})

    assert result == "已在用户标签 T1 执行脚本\nJS 执行结果: ***"


@pytest.mark.parametrize(
    "tool_input",
    [
        {"action": "click", "selector": "#go", "target": "user"},
        {"action": "type", "selector": "#q", "text": "x", "target": "user"},
        {"action": "js", "script": "1", "target": "user"},
        {"action": "navigate", "url": "https://a.example", "target": "user"},
        {"action": "press_key", "key": "Enter", "target": "user"},
        {"action": "press_key", "key": "Enter"},
    ],
)
def test_user_writes_are_neither_readonly_nor_parallel_safe(tool_input: dict[str, object]) -> None:
    from app.agent.services.tool_protocol import is_parallel_safe_tool_call, is_readonly_tool_call

    assert not is_readonly_tool_call("browser", tool_input)
    assert not is_parallel_safe_tool_call("browser", tool_input)


def test_description_explains_user_writes_and_stop_codes() -> None:
    description = browser.description
    for token in (
        "press_key",
        "BROWSER_USER_TAB_READONLY_SURFACE",
        "USER_TOOK_OVER",
        "AGENT_STOPPED_BY_USER",
        "PAGE_CHANGED",
    ):
        assert token in description
    assert "it never clicks" not in description


@pytest.mark.asyncio
async def test_browser_tabs_renders_active_marker() -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_tabs = AsyncMock(
            return_value={
                "tabs": [
                    {"tab_id": "A", "url": "https://a.example/"},
                    {"tab_id": "B", "url": "https://b.example/"},
                ],
                "active_tab": "B",
            }
        )
        result = await browser.ainvoke({"action": "tabs"})

    assert "* B" in result
    assert "  A" in result


@pytest.mark.asyncio
async def test_browser_login_needs_credentials_hint_mentions_ask_user() -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_login = AsyncMock(return_value={"status": "needs_credentials"})
        result = await browser.ainvoke({"action": "login", "domain": "example.com"})

    assert "ask_user" in result
    assert "credential" in result
    proxy_factory.return_value.browser_tool_login.assert_awaited_once_with(
        thread_id="default", domain="example.com", submit=True
    )
