"""<browser_rules> 与 browser 工具 description 里 target="user" 写动作的口径（用户 11-17 定）。

任务需要时可直接操作内嵌浏览器标签，不必等用户要求；提交 / 支付 / 发送 / 删除前仍须先问；
接手、停止、PAGE_CHANGED 的处理不变。两处文案必须同口径。

上面这些是 Windows 原文的口径，所以显式传 ``platform="win32"``。Linux 上用户的标签只读：
<browser_rules> 换掉的那几行（`app.linux_wording` 的 ``BROWSER_RULE_LINES``）在本文件后半查，
工具 description 的 Linux 写法见 ``app/test_linux_wording.py``。
"""

import pytest

from app import host_platform, linux_wording
from app.agent.prompts import browser_rules
from app.agent.prompts.browser_rules import get_browser_rules
from app.tools.browser_description import BROWSER_TOOL_DESCRIPTION, build_browser_description

_CONFIRM_FIRST = "submits, pays, sends or deletes"
_WINDOWS = "win32"
_LINUX = "linux"
_NON_LINUX_PLATFORMS = ("win32", "darwin")


def _flat(text: str) -> str:
    return " ".join(text.split())


def test_rules_allow_acting_on_user_tab_when_task_needs_it() -> None:
    rules = _flat(get_browser_rules(platform=_WINDOWS))
    assert "When the task needs it, act on the user's in-app browser tab directly" in rules
    assert "you do not have to wait for the user to ask" in rules
    assert "if they only want you to look" not in rules
    assert "when the user asks you to operate it" not in rules


def test_rules_keep_confirm_and_takeover_red_lines() -> None:
    for multimodal in (False, True):
        rules = _flat(get_browser_rules(supports_multimodal=multimodal, platform=_WINDOWS))
        assert f"Before anything that {_CONFIRM_FIRST} on the user's page, confirm with the user first." in rules
        assert "On USER_TOOK_OVER or AGENT_STOPPED_BY_USER, stop acting on that page" in rules
        assert "On PAGE_CHANGED, read the page again" in rules
        assert 'Do not use target="user" for general research.' in rules


def test_tool_description_matches_rules() -> None:
    desc = _flat(BROWSER_TOOL_DESCRIPTION)
    assert "Use them directly when the task needs it" in desc
    assert f"before anything that {_CONFIRM_FIRST}, confirm with the user first" in desc
    # 岛形态只读、外部标签与登录类动作不接受 target="user" 的口径不变。
    assert "in island mode they fail with BROWSER_USER_TAB_READONLY_SURFACE" in desc
    assert "USER_TOOK_OVER / AGENT_STOPPED_BY_USER mean stop acting on that tab" in desc
    assert 'open and tab management never take target="user"' in desc


def test_description_explains_user_writes_and_stop_codes() -> None:
    # 原在 app/tools/test_browser_tool.py，查的是工具对象的 description；那份在 Linux 上换成了只读的
    # 说法，所以挪到这里固定按 Windows 取。
    description = build_browser_description(_WINDOWS)
    for token in (
        "press_key",
        "BROWSER_USER_TAB_READONLY_SURFACE",
        "USER_TOOK_OVER",
        "AGENT_STOPPED_BY_USER",
        "PAGE_CHANGED",
    ):
        assert token in description
    assert "it never clicks" not in description


# ── Linux：用户的标签只读 ──────────────────────────────────────────────────────


def _original_browser_rules(supports_multimodal: bool) -> str:
    """<browser_rules> 模板原文渲染的结果（没有经过任何平台替换）。"""
    screenshot_rule = (
        browser_rules._SCREENSHOT_NATIVE_VISION if supports_multimodal else browser_rules._SCREENSHOT_VISION_TOOL
    )
    return browser_rules._BROWSER_RULES_TEMPLATE.format(screenshot_rule=screenshot_rule)


@pytest.mark.parametrize("supports_multimodal", [False, True])
def test_every_browser_rule_replacement_still_matches_the_original(supports_multimodal: bool) -> None:
    original = _original_browser_rules(supports_multimodal)
    assert linux_wording.unmatched_lines(original, linux_wording.BROWSER_RULE_LINES) == []


@pytest.mark.parametrize("platform", _NON_LINUX_PLATFORMS)
@pytest.mark.parametrize("supports_multimodal", [False, True])
def test_browser_rules_are_the_original_text_off_linux(platform: str, supports_multimodal: bool) -> None:
    rules = get_browser_rules(supports_multimodal=supports_multimodal, platform=platform)
    assert rules == _original_browser_rules(supports_multimodal)


def test_browser_rules_default_to_the_running_platform(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(host_platform, "current_platform", lambda: _WINDOWS)
    assert get_browser_rules() == _original_browser_rules(False)
    monkeypatch.setattr(host_platform, "current_platform", lambda: _LINUX)
    assert get_browser_rules() == get_browser_rules(platform=_LINUX)


@pytest.mark.parametrize("supports_multimodal", [False, True])
def test_browser_rules_on_linux_say_the_user_page_is_read_only(supports_multimodal: bool) -> None:
    rules = get_browser_rules(supports_multimodal=supports_multimodal, platform=_LINUX)
    assert "act on the user's in-app browser tab directly" not in rules
    assert "USER_TOOK_OVER" not in rules
    assert "BROWSER_USER_TAB_READONLY_SURFACE" in rules
    lines = rules.split("\n")
    assert lines[0] == f"<{browser_rules.BROWSER_RULES_TAG}>"
    assert lines[-1] == f"</{browser_rules.BROWSER_RULES_TAG}>"
    original = _original_browser_rules(supports_multimodal).split("\n")
    # 换两条、去两条；没进对照表的行（两个平台通用）原样保留、顺序不变。
    assert len(lines) == len(original) - 2
    shared = [line for line in original if line not in linux_wording.BROWSER_RULE_LINES]
    assert [line for line in lines if line in original] == shared


# 登录只在有开着的内嵌网页标签时带得上；「只用我的浏览器」在 Linux 界面上没有。
_LINUX_LOGIN_RULE = "carries the user's sign-in only while an in-app web tab is open"
_LOGIN_SHARED_RULE = "The background browser shares the user's login state."
_MY_BROWSER_ONLY_RULE = (
    '- If the background browser is disabled ("My browser only" in Island settings), do not retry or work around it; '
    'use target="user", or tell the user where to change the setting.'
)


@pytest.mark.parametrize("supports_multimodal", [False, True])
def test_browser_rules_on_linux_say_when_login_is_carried(supports_multimodal: bool) -> None:
    rules = get_browser_rules(supports_multimodal=supports_multimodal, platform=_LINUX)
    assert _LINUX_LOGIN_RULE in rules
    assert "LOGIN_SOURCE_TAB_REQUIRED" in rules
    assert "shares the user's login state" not in rules
    assert "My browser only" not in rules
    assert 'use target="user", or tell the user' not in rules
    # 密码那半句两个平台通用。
    assert "use the login and fill_generated_password actions, which go through the vault" in rules


@pytest.mark.parametrize("platform", _NON_LINUX_PLATFORMS)
def test_browser_rules_keep_login_and_my_browser_only_off_linux(platform: str) -> None:
    rules = get_browser_rules(platform=platform)
    assert _LOGIN_SHARED_RULE in rules
    assert _MY_BROWSER_ONLY_RULE in _flat(rules)
    assert _LINUX_LOGIN_RULE not in rules
    assert "LOGIN_SOURCE_TAB_REQUIRED" not in rules


def test_tool_description_names_in_app_tab_without_edge_suffix() -> None:
    # 结果头没有「（Microsoft Edge 窗口）」后缀时读的是内嵌标签，不能说成用户的 Edge。
    desc = _flat(BROWSER_TOOL_DESCRIPTION)
    assert "（Microsoft Edge 窗口）, is this app's own in-app tab" in desc
    assert "never call it the user's Edge or browser" in desc
    assert "On BROWSER_USER_TAB_MISSING, relay its steps to the user." in desc
