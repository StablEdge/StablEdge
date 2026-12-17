"""按宿主能力隐藏工具与执行层拒绝（host_capability_policy）。"""

from __future__ import annotations

from typing import get_args

import pytest

from app.agent import team_hooks
from app.agent.services import host_capability_policy as policy
from app.agent.services.host_capability_policy import (
    AGENT_BROWSER,
    AVAILABLE,
    BROWSER_ACTION_REQUIREMENTS,
    BROWSER_TARGET_ACTIONS,
    BROWSER_USER_SESSION,
    CAPABILITY_FIELDS,
    DESKTOP_NOTIFY,
    ENTERPRISE_CONTEXT,
    HOST_CAPABILITIES_KEY,
    HOST_CAPABILITY_UNAVAILABLE,
    SCREEN_CAPTURE,
    TOOL_REQUIREMENTS,
    apply_host_capabilities,
    host_capability_block,
    normalize,
    same_tool_capabilities,
)
from app.tools import browser_user_write
from app.tools.browser_session_free import BrowserNoUserSessionTool
from app.tools.browser_tool import BrowserAction, browser
from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME
from app.tools.screenshot_tool import take_screenshot

#: 转发工具经团队版登记点取（被剥模块不直接 import）。
(share_with_colleague,) = team_hooks.share_tools()

_ALL = {name: AVAILABLE for name in CAPABILITY_FIELDS}
_HEADLESS = {
    SCREEN_CAPTURE: "no_display",
    AGENT_BROWSER: "unavailable",
    DESKTOP_NOTIFY: "no_session",
    BROWSER_USER_SESSION: "unavailable",
}
_NO_USER_SESSION = {**_ALL, BROWSER_USER_SESSION: "unavailable"}
_PERSONAL = {**_ALL, ENTERPRISE_CONTEXT: "unavailable"}


def _browser_actions() -> dict[str, type]:
    members = get_args(get_args(BrowserAction)[0])
    return {get_args(model.model_fields["action"].annotation)[0]: model for model in members}


def _meta(capabilities) -> dict:
    return {HOST_CAPABILITIES_KEY: capabilities}


def test_old_host_without_snapshot_or_field_counts_as_available() -> None:
    assert normalize(None) == _ALL
    assert normalize("garbage") == _ALL
    assert normalize({SCREEN_CAPTURE: "no_display"}) == {**_ALL, SCREEN_CAPTURE: "no_display"}


def test_unknown_values_are_kept_and_count_as_unavailable() -> None:
    caps = normalize({SCREEN_CAPTURE: "fancy_new_state", AGENT_BROWSER: None})
    assert caps[SCREEN_CAPTURE] == "fancy_new_state"
    assert caps[AGENT_BROWSER] == "None"
    assert [tool.name for tool in apply_host_capabilities([take_screenshot, browser], caps)] == []


def test_requirements_name_real_tools_and_actions() -> None:
    assert set(TOOL_REQUIREMENTS) == {take_screenshot.name, browser.name, share_with_colleague.name}
    actions = _browser_actions()
    assert set(BROWSER_ACTION_REQUIREMENTS) <= set(actions)
    assert set(BROWSER_ACTION_REQUIREMENTS.values()) == {BROWSER_USER_SESSION}
    with_target = {name for name, model in actions.items() if "target" in model.model_fields}
    assert set(BROWSER_TARGET_ACTIONS) == with_target
    assert policy.BROWSER_TARGET_USER == browser_user_write.TARGET_USER


def test_all_available_keeps_the_same_tool_objects() -> None:
    tools = [take_screenshot, browser]
    kept = apply_host_capabilities(tools, _ALL)
    assert kept == tools and all(a is b for a, b in zip(kept, tools, strict=True))
    assert apply_host_capabilities(tools, None) == tools


@pytest.mark.parametrize("value", ["no_display", "no_permission", "unsupported"])
def test_screenshot_is_hidden_without_a_screen(value: str) -> None:
    kept = apply_host_capabilities([take_screenshot, browser], {**_ALL, SCREEN_CAPTURE: value})
    assert [tool.name for tool in kept] == [browser.name]


def test_browser_is_hidden_without_an_agent_browser() -> None:
    assert apply_host_capabilities([browser], {**_ALL, AGENT_BROWSER: "unavailable"}) == []


def test_browser_without_user_session_is_swapped_for_the_session_free_variant() -> None:
    (swapped,) = apply_host_capabilities([browser], _NO_USER_SESSION)
    assert swapped.name == browser.name
    assert isinstance(swapped, BrowserNoUserSessionTool)


def test_desktop_notify_does_not_change_the_tool_surface() -> None:
    assert same_tool_capabilities(_ALL, {**_ALL, DESKTOP_NOTIFY: "no_session"})
    assert same_tool_capabilities(None, _ALL)
    assert same_tool_capabilities({**_ALL, SCREEN_CAPTURE: "no_display"}, {**_ALL, SCREEN_CAPTURE: "no_permission"})
    assert not same_tool_capabilities(_ALL, {**_ALL, SCREEN_CAPTURE: "no_display"})
    assert not same_tool_capabilities(_ALL, _NO_USER_SESSION)


def test_personal_account_hides_and_rejects_colleague_share() -> None:
    tools = [take_screenshot, browser, share_with_colleague]
    assert [tool.name for tool in apply_host_capabilities(tools, _PERSONAL)] == [take_screenshot.name, browser.name]
    assert apply_host_capabilities(tools, {**_ALL, ENTERPRISE_CONTEXT: AVAILABLE}) == tools
    assert not same_tool_capabilities(_ALL, _PERSONAL)
    message = host_capability_block(share_with_colleague.name, {}, _meta(_PERSONAL))
    assert message is not None and "personal account" in message
    call = {"name": share_with_colleague.name, "arguments": {}}
    assert host_capability_block(CALL_DEFERRED_TOOL_NAME, call, _meta(_PERSONAL)) is not None
    assert host_capability_block(share_with_colleague.name, {}, _meta(_HEADLESS)) is None


def test_screenshot_call_is_rejected_with_the_reason() -> None:
    message = host_capability_block(take_screenshot.name, {}, _meta(_HEADLESS))
    assert message is not None
    assert message.startswith(f"Error: {HOST_CAPABILITY_UNAVAILABLE}: `take_screenshot`")
    assert "no screen" in message


@pytest.mark.parametrize("action", sorted(BROWSER_ACTION_REQUIREMENTS))
def test_login_actions_are_rejected_without_user_session(action: str) -> None:
    message = host_capability_block(browser.name, {"action": action}, _meta(_NO_USER_SESSION))
    assert message is not None and HOST_CAPABILITY_UNAVAILABLE in message and f"`{action}`" in message


@pytest.mark.parametrize("action", BROWSER_TARGET_ACTIONS)
def test_user_target_is_rejected_without_user_session(action: str) -> None:
    message = host_capability_block(browser.name, {"action": action, "target": "user"}, _meta(_NO_USER_SESSION))
    assert message is not None and 'target="user"' in message
    assert host_capability_block(browser.name, {"action": action, "target": "agent"}, _meta(_NO_USER_SESSION)) is None
    assert host_capability_block(browser.name, {"action": action, "target": "user"}, _meta(_ALL)) is None


def test_whole_browser_is_rejected_without_an_agent_browser() -> None:
    message = host_capability_block(browser.name, {"action": "open", "url": "https://a"}, _meta(_HEADLESS))
    assert message is not None and "`browser` is not available" in message


def test_deferred_wrapper_is_unwrapped_before_judging() -> None:
    call = {"name": take_screenshot.name, "arguments": {}}
    assert host_capability_block(CALL_DEFERRED_TOOL_NAME, call, _meta(_HEADLESS)) is not None
    login = {"name": browser.name, "arguments": {"action": "login", "domain": "a.com"}}
    assert host_capability_block(CALL_DEFERRED_TOOL_NAME, login, _meta(_NO_USER_SESSION)) is not None


def test_old_host_and_unrelated_tools_are_never_rejected() -> None:
    assert host_capability_block(take_screenshot.name, {}, {}) is None
    assert host_capability_block(browser.name, {"action": "login", "domain": "a.com"}, {}) is None
    assert host_capability_block("pdf_read", {"path": "a.pdf"}, _meta(_HEADLESS)) is None
