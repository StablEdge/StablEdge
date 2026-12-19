"""Browser rules — when to use the background browser and its red lines.

标准流程（open → text → click/type → close）、target="user" 的 surface 字段、多标签、登录与凭据流程、
反爬切换、CSS 选择器优先级都在 browser 工具 description 里（browser_description.py）。

规则按 Windows 写；宿主是 Linux 时按 `app.linux_wording` 的 ``BROWSER_RULE_LINES`` 换掉四条：
「直接操作用户的标签」换成只读的说法、「用户接手 / 停止」去掉（用户的网页标签只读），「只用我的浏览器」去掉
（Linux 界面上没有这项设置），「登录」换成只有开着内嵌网页标签时才带得上的说法；其余行共用。
"""

from app import linux_wording
from app.host_platform import is_linux

BROWSER_RULES_TAG = "browser_rules"

# 截图的"看"法按 agent 模型能力分支（与 file_rules / filter_tools_by_vision 同一判定）。
_SCREENSHOT_NATIVE_VISION = (
    "Screenshots are attached as images right after the tool result; keep working and do not end your turn to wait."
)
_SCREENSHOT_VISION_TOOL = "Inspect screenshots with analyze_image."

_BROWSER_RULES_TEMPLATE = """\
<browser_rules>
- The browser tool drives your own background browser, which the user cannot see. Check the page with text or \
screenshot and report what you saw and did. {screenshot_rule} Close it when finished.
- When the user refers to the page they are looking at (for example "this page" or "look at this page for me"), read it with \
target="user". Do not use target="user" for general research.
- When the task needs it, act on the user's in-app browser tab directly (click / type / press_key / js / navigate \
/ scroll with target="user"); you do not have to wait for the user to ask. Before anything that submits, pays, sends or \
deletes on the user's page, confirm with the user first.
- On USER_TOOK_OVER or AGENT_STOPPED_BY_USER, stop acting on that page and ask the user how to continue; do not \
retry. On PAGE_CHANGED, read the page again (text or screenshot with target="user") before the next write.
- If the background browser is disabled ("My browser only" in Island settings), do not retry or work around it; \
use target="user", or tell the user where to change the setting.
- The background browser shares the user's login state. Never invent passwords and never ask the user for one: \
use the login and fill_generated_password actions, which go through the vault.
- If a site keeps blocking you with a verification page, stop retrying; switch to another source or tell the user.
</browser_rules>"""


def get_browser_rules(*, supports_multimodal: bool = False, platform: str | None = None) -> str:
    """``platform`` 同 ``sys.platform``，不传按本机；Linux 上换掉对照表里的几行。"""
    rules = _BROWSER_RULES_TEMPLATE.format(
        screenshot_rule=_SCREENSHOT_NATIVE_VISION if supports_multimodal else _SCREENSHOT_VISION_TOOL
    )
    if is_linux(platform):
        return linux_wording.replace_lines(rules, linux_wording.BROWSER_RULE_LINES)
    return rules
