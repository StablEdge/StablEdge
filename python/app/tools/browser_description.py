"""browser 工具的 description：具体怎么调用（从 system prompt 的浏览器规则挪过来）。

system 的 <browser_rules> 只留「什么时候用、红线」；流程、target="user"、多标签、登录、反爬、
选择器细节都写在这里，随工具定义下发。

宿主是 Linux 时 :func:`build_browser_description` 换掉三处（文字在 `app.linux_wording`）：
target="user" 那一段（Linux 上用户的页面只读、岛形态读不到系统浏览器、专用 Chrome 窗口 Agent 不碰）、
登录那一段开头的两句（登录只从当时开着的内嵌网页标签带过来、没有「询问」档；后半段 Agent 自己的账号照旧）和
反爬那一段（不换真实窗口重试）。其它平台用 ``BROWSER_TOOL_DESCRIPTION`` 原文。
"""

from app import linux_wording
from app.host_platform import is_linux

_SUMMARY = (
    "Operate the background agent browser (invisible to the user; one browser process per conversation, "
    "multiple tabs). Choose exactly one action: open, navigate, click, type, press_key, scroll, text, js, "
    "screenshot, tabs, switch_tab, close_tab, close, set_login_sharing, login, or fill_generated_password."
)

_FLOW = """\
Flow: always start with open(url); without a session every other action fails and never falls back to the \
user's browser. Then text(selector) to read, click / type to interact, screenshot for visual checks (the \
screenshot is attached as an image automatically), press_key(key) for one key: Enter, Tab, Escape, Backspace, \
Delete, ArrowLeft / ArrowUp / ArrowRight / ArrowDown, Home, End, PageUp, PageDown, Space, or a single character \
(letter, digit, punctuation, or a non-ASCII character such as Chinese); key combinations such as Control+A are \
not supported (use type for text), and an unknown key fails with BROWSER_KEY_UNSUPPORTED. close when done. Long text results are truncated. scroll(direction=up|down|left|right|\
top|bottom, amount? in pixels, default about one screen) scrolls the page, or the element matched by selector \
when both are given (if the page itself cannot scroll, the largest scrollable area on it); scroll(selector) alone \
brings that element to the middle of the view. The result gives the new position and whether it moved; use it \
to load lazy content or reach parts of long pages before text / screenshot."""

_USER_TARGET = """\
target="user" (no open needed) works on the page the user is looking at. text and screenshot read it; the \
result's surface field says what was read: workspace = the user's in-app browser tab; system_browser = the \
user's own system browser window in island mode (the browser field names it; only visible rendered text, \
selector ignored; if no browser is open it errors, so say so instead of retrying). A result header without \
the "（<browser> 窗口）" suffix, e.g. （Microsoft Edge 窗口）, is this app's own in-app tab: never call it the \
user's Edge or browser. On BROWSER_USER_TAB_MISSING, relay its steps to the user. click, type, press_key, js, \
navigate and scroll also accept target="user" and act on the user's in-app browser tab in the workspace form only; \
in island mode they fail with BROWSER_USER_TAB_READONLY_SURFACE. Use them directly when the task needs it; \
before anything that submits, pays, sends or deletes, confirm with the user first. Each result names the tab \
and the URL after the action. The user watches and can click or type in the page to take over, or press Stop. Errors come back \
as "CODE: message": USER_TOOK_OVER / AGENT_STOPPED_BY_USER mean stop acting on that tab; PAGE_CHANGED means \
the page moved since you last looked, so read it again before the next write. login, \
fill_generated_password, open and tab management never take target="user". Default target="agent" is your \
background browser."""

_TABS = """\
Tabs: open(new_tab=true) opens a tab, tabs lists them, switch_tab(tab_id) switches, close_tab closes one. Other \
actions use the active tab unless you pass tab_id. Use tabs to compare pages instead of navigating back and forth."""

_LOGIN_SHARING = """\
Login state is shared with the user's in-app browser by default. When sharing is set to "Ask", the host asks the \
user on the first visit to a site; the result is the login-state line in the open / navigate result, so do not \
ask again with ask_user."""

_LOGIN_ACCOUNTS = """\
To use the agent's own account: navigate to the login page, then login(domain, username?). On \
needs_credentials call ask_user(input_kind="credential", domain=...): the user types into a card, the password \
goes straight to the local vault and you only learn whether it was saved and the username; then login again. \
If the vault holds several agent accounts for the site, login returns needs_account_choice with candidates \
(usernames only) and fills nothing: call login again with username set to one of the candidates; if it is unclear \
which account to use, ask the user with ask_user. After credential_declined do not ask again. If login returns submitted with verified=false, check text / \
screenshot for a CAPTCHA or wrong password instead of retrying blindly. To register, fill the username fields, \
then fill_generated_password(domain, username, password_selector, confirm_selector?) so the host generates and \
stores a strong password; submit, then verify once with login. You never see plaintext passwords: any password \
used in this session is replaced with *** in text / js results. set_login_sharing(enabled, reason) shows a \
security confirmation card."""

_LOGIN = _LOGIN_SHARING + " " + _LOGIN_ACCOUNTS

_ANTI_BOT = """\
Verification pages ("Just a moment" and similar): wait a few seconds, then read text again. After two hits on \
the same site the host retries in a real window and notes it in the open / navigate result; if the result says \
earlier tabs were closed, old tab_ids are invalid. A site still blocked in the real window needs a human: use \
fetch_page or other sources, or tell the user."""

_SELECTORS = """\
Selectors, most to least stable: [data-testid="..."], #id, attribute selectors such as button[type="submit"], \
.class, structural selectors such as form > button:first-child (fragile)."""

BROWSER_TOOL_DESCRIPTION = "\n\n".join([_SUMMARY, _FLOW, _USER_TARGET, _TABS, _LOGIN, _ANTI_BOT, _SELECTORS])


def _anti_bot_section(platform: str | None) -> str:
    """反爬那一段：Linux 上不换真实窗口重试（文字在 `app.linux_wording`）。"""
    return linux_wording.BROWSER_ANTI_BOT_SECTION if is_linux(platform) else _ANTI_BOT


def build_browser_description(platform: str | None = None) -> str:
    """browser 工具在 ``platform``（同 ``sys.platform``，不传按本机）上的 description。"""
    if not is_linux(platform):
        return BROWSER_TOOL_DESCRIPTION
    user_target = linux_wording.BROWSER_USER_TARGET_SECTION
    login = linux_wording.BROWSER_LOGIN_SHARING_LEAD + " " + _LOGIN_ACCOUNTS
    anti_bot = _anti_bot_section(platform)
    return "\n\n".join([_SUMMARY, _FLOW, user_target, _TABS, login, anti_bot, _SELECTORS])


# 宿主没有用户标签与内嵌登录态时（`host_capabilities.browser_user_session` 不可用）的变体：
# 去掉 target="user" 与登录三个动作的说明，见 `browser_session_free`。反爬那一段同样按本机平台取。
_SESSION_FREE_SUMMARY = (
    "Operate the background agent browser (invisible to the user; one browser process per conversation, "
    "multiple tabs). Choose exactly one action: open, navigate, click, type, press_key, scroll, text, js, "
    "screenshot, tabs, switch_tab, close_tab, or close."
)

_NO_USER_SESSION = """\
This host has no user browser tabs and no in-app login state: target is always "agent", and login sharing, \
login and fill_generated_password are not available. Sites open signed out; if a task needs the user's \
account, tell the user to do that part in the desktop app."""

BROWSER_SESSION_FREE_DESCRIPTION = "\n\n".join(
    [_SESSION_FREE_SUMMARY, _FLOW, _NO_USER_SESSION, _TABS, _anti_bot_section(None), _SELECTORS]
)

__all__ = ["BROWSER_SESSION_FREE_DESCRIPTION", "BROWSER_TOOL_DESCRIPTION", "build_browser_description"]
