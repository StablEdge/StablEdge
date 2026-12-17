"""<browser_rules> 与 browser 工具 description 里 target="user" 写动作的口径（用户 11-17 定）。

任务需要时可直接操作内嵌浏览器标签，不必等用户要求；提交 / 支付 / 发送 / 删除前仍须先问；
接手、停止、PAGE_CHANGED 的处理不变。两处文案必须同口径。
"""

from app.agent.prompts.browser_rules import get_browser_rules
from app.tools.browser_description import BROWSER_TOOL_DESCRIPTION

_CONFIRM_FIRST = "submits, pays, sends or deletes"


def _flat(text: str) -> str:
    return " ".join(text.split())


def test_rules_allow_acting_on_user_tab_when_task_needs_it() -> None:
    rules = _flat(get_browser_rules())
    assert "When the task needs it, act on the user's in-app browser tab directly" in rules
    assert "you do not have to wait for the user to ask" in rules
    assert "if they only want you to look" not in rules
    assert "when the user asks you to operate it" not in rules


def test_rules_keep_confirm_and_takeover_red_lines() -> None:
    for multimodal in (False, True):
        rules = _flat(get_browser_rules(supports_multimodal=multimodal))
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


def test_tool_description_names_in_app_tab_without_edge_suffix() -> None:
    # 结果头没有「（Microsoft Edge 窗口）」后缀时读的是内嵌标签，不能说成用户的 Edge。
    desc = _flat(BROWSER_TOOL_DESCRIPTION)
    assert "（Microsoft Edge 窗口）, is this app's own in-app tab" in desc
    assert "never call it the user's Edge or browser" in desc
    assert "On BROWSER_USER_TAB_MISSING, relay its steps to the user." in desc
