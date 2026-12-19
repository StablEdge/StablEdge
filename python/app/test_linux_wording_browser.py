"""browser 工具说明按宿主平台取文字：Linux 上换掉 Windows 专属的几段，其它平台一个字不变。

从 `test_linux_wording.py` 拆出来的 browser 部分（原文件留平台判断、终端、<host_protection>、secret_env）。
<browser_rules> 里的 Linux 对照表（``BROWSER_RULE_LINES``）由 `app/agent/prompts/test_browser_rules.py` 查。
"""

from __future__ import annotations

import sys

import pytest

from app import linux_wording
from app.tools import browser_description
from app.tools.browser_description import build_browser_description
from app.tools.browser_tool import browser

_LINUX = "linux"
_NON_LINUX_PLATFORMS = ("win32", "darwin")

#: Linux 上宿主不会做的事，说明里不能再许诺。
_REAL_WINDOW_PROMISE = "real window"


@pytest.mark.parametrize("platform", _NON_LINUX_PLATFORMS)
def test_browser_description_is_the_original_text_off_linux(platform: str) -> None:
    assert build_browser_description(platform) is browser_description.BROWSER_TOOL_DESCRIPTION
    assert _REAL_WINDOW_PROMISE in build_browser_description(platform)


def test_browser_description_on_linux_does_not_promise_a_real_window_retry() -> None:
    description = build_browser_description(_LINUX)
    assert _REAL_WINDOW_PROMISE not in description
    original = browser_description.BROWSER_TOOL_DESCRIPTION.split("\n\n")
    sections = description.split("\n\n")
    # 只换了 target="user"、登录和反爬三段，其余各段与原文相同、顺序不变。
    assert len(sections) == len(original) == 7
    changed = [index for index, (new, old) in enumerate(zip(sections, original, strict=True)) if new != old]
    user_target = original.index(browser_description._USER_TARGET)
    login = original.index(browser_description._LOGIN)
    anti_bot = original.index(browser_description._ANTI_BOT)
    assert changed == sorted([user_target, login, anti_bot])
    assert sections[user_target] == linux_wording.BROWSER_USER_TARGET_SECTION
    assert sections[login] == linux_wording.BROWSER_LOGIN_SHARING_LEAD + " " + browser_description._LOGIN_ACCOUNTS
    assert sections[anti_bot] == linux_wording.BROWSER_ANTI_BOT_SECTION
    for marker in ("wait a few seconds, then read text again", "use fetch_page or other sources", "tell the user"):
        assert marker in sections[anti_bot]
    assert len(description) <= len(browser_description.BROWSER_TOOL_DESCRIPTION)


def test_browser_description_on_linux_says_the_user_page_is_read_only() -> None:
    description = build_browser_description(_LINUX)
    assert linux_wording.BROWSER_USER_TARGET_SECTION in description
    # 原文「工作区形态能写、只有岛形态只读」的说法在 Linux 上不成立。
    assert "in island mode they fail with" not in description
    assert "USER_TOOK_OVER" not in description
    for marker in ("BROWSER_USER_TAB_READONLY_SURFACE", "BROWSER_USER_TAB_HIDDEN", '"dedicated Chrome" window'):
        assert marker in description
    assert build_browser_description("win32") == browser_description.BROWSER_TOOL_DESCRIPTION


def test_browser_description_on_linux_says_login_needs_an_open_in_app_tab() -> None:
    description = build_browser_description(_LINUX)
    for marker in (
        "in-app web tabs by default",
        "LOGIN_SOURCE_TAB_REQUIRED",
        'There is no "Ask" mode on this system.',
    ):
        assert marker in description
    assert 'When sharing is set to "Ask"' not in description
    # 后半段（Agent 自己的账号、凭据流程）照原文。
    original = browser_description.BROWSER_TOOL_DESCRIPTION.split("\n\n")
    login = description.split("\n\n")[original.index(browser_description._LOGIN)]
    assert "To use the agent's own account: navigate to the login page" in login
    assert login.endswith("security confirmation card.")


def test_browser_login_section_off_linux_is_unchanged_across_the_split() -> None:
    description = build_browser_description("win32")
    assert description == browser_description.BROWSER_TOOL_DESCRIPTION
    # 跨过 _LOGIN_SHARING / _LOGIN_ACCOUNTS 拆分处的整句：拆完逐字没变。
    assert (
        "so do not ask again with ask_user. To use the agent's own account: navigate to the login page, "
        "then login(domain, username?)."
    ) in description


def test_browser_user_target_section_has_no_stray_line_breaks() -> None:
    # 三引号续行写法：每行行尾都有反斜杠，渲染出来是一整段、没有前导空行。
    section = linux_wording.BROWSER_USER_TARGET_SECTION
    assert "\n" not in section
    assert section.startswith('target="user" (no open needed)')
    assert "  " not in section


def test_browser_login_sharing_lead_has_no_stray_line_breaks() -> None:
    section = linux_wording.BROWSER_LOGIN_SHARING_LEAD
    assert "\n" not in section
    assert section.startswith("Login state is shared with the user's in-app web tabs by default:")
    assert section.endswith('There is no "Ask" mode on this system.')
    assert "  " not in section


def test_browser_tool_object_carries_the_text_of_the_running_platform() -> None:
    assert browser.description == build_browser_description(sys.platform)
