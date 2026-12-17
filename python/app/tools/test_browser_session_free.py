"""没有用户标签与内嵌登录态时的 browser 变体（browser_session_free）。"""

from __future__ import annotations

from typing import get_args

import pytest

from app.agent.services.host_capability_policy import BROWSER_ACTION_REQUIREMENTS, BROWSER_TARGET_ACTIONS
from app.primitives.function_calling import convert_to_tool_schema
from app.tools.browser_description import BROWSER_SESSION_FREE_DESCRIPTION, BROWSER_TOOL_DESCRIPTION
from app.tools.browser_session_free import SessionFreeBrowserAction, browser_session_free
from app.tools.browser_tool import BrowserAction, browser


def _actions(union) -> dict[str, type]:
    members = get_args(get_args(union)[0])
    return {get_args(model.model_fields["action"].annotation)[0]: model for model in members}


def test_same_name_without_user_session_actions() -> None:
    full, free = _actions(BrowserAction), _actions(SessionFreeBrowserAction)
    assert browser_session_free.name == browser.name
    assert set(free) == set(full) - set(BROWSER_ACTION_REQUIREMENTS)


def test_target_only_allows_the_agent_browser() -> None:
    free = _actions(SessionFreeBrowserAction)
    for action in BROWSER_TARGET_ACTIONS:
        field = free[action].model_fields["target"]
        assert get_args(field.annotation) == ("agent",)
        assert field.default == "agent"


def test_description_drops_user_target_and_login_sections() -> None:
    assert 'target="user"' in BROWSER_TOOL_DESCRIPTION
    assert 'target="user"' not in BROWSER_SESSION_FREE_DESCRIPTION
    for action in BROWSER_ACTION_REQUIREMENTS:
        assert f"{action}(" not in BROWSER_SESSION_FREE_DESCRIPTION
    assert browser_session_free.description == BROWSER_SESSION_FREE_DESCRIPTION


def test_parse_accepts_agent_actions() -> None:
    parsed = browser_session_free._parse_input({"action": "click", "selector": "#ok"}, None)
    assert parsed == {"action": "click", "selector": "#ok", "target": "agent"}


@pytest.mark.parametrize(
    "payload",
    [
        {"action": "click", "selector": "#ok", "target": "user"},
        {"action": "login", "domain": "example.com"},
        {"action": "set_login_sharing", "enabled": True, "reason": "x"},
        {"action": "fill_generated_password", "domain": "a.com", "username": "u", "password_selector": "#p"},
    ],
)
def test_parse_rejects_user_session_payloads(payload: dict) -> None:
    with pytest.raises(ValueError):
        browser_session_free._parse_input(payload, None)


def test_openai_schema_differs_and_full_browser_is_untouched() -> None:
    free = convert_to_tool_schema(browser_session_free)
    full = convert_to_tool_schema(browser)
    assert free["function"]["name"] == full["function"]["name"] == "browser"
    assert free != full
    assert browser.description == BROWSER_TOOL_DESCRIPTION
