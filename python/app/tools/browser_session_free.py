"""没有用户标签与内嵌登录态时的 browser 工具变体（``host_capabilities.browser_user_session`` 不可用）。

同名 ``browser``、同一套执行，只是参数定义里没有 ``target="user"``，也没有 ``set_login_sharing``、
``login``、``fill_generated_password`` 三个动作，描述去掉对应段落。不注册进工具表：
``host_capability_policy.apply_host_capabilities`` 在 bind / tool_search 时把注册表里的 browser 换成它；
执行仍由注册表里的 browser 跑，宿主做不到的调用由执行层按实时能力拒绝。``browser_tool`` 不动。
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, RootModel

from app.tools.browser_actions import (
    BrowserCloseAction,
    BrowserCloseTabAction,
    BrowserNavigateAction,
    BrowserOpenAction,
    BrowserScreenshotAction,
    BrowserSwitchTabAction,
    BrowserTabsAction,
    BrowserTextAction,
)
from app.tools.browser_description import BROWSER_SESSION_FREE_DESCRIPTION
from app.tools.browser_tool import BrowserTool
from app.tools.browser_user_write import (
    BrowserClickAction,
    BrowserJsAction,
    BrowserPressKeyAction,
    BrowserScrollAction,
    BrowserTypeAction,
)

AgentOnlyTarget = Literal["agent"]
"""只剩 agent 浏览器：没有用户标签可指。"""


class AgentNavigateAction(BrowserNavigateAction):
    target: AgentOnlyTarget = "agent"


class AgentClickAction(BrowserClickAction):
    target: AgentOnlyTarget = "agent"


class AgentTypeAction(BrowserTypeAction):
    target: AgentOnlyTarget = "agent"


class AgentTextAction(BrowserTextAction):
    target: AgentOnlyTarget = "agent"


class AgentJsAction(BrowserJsAction):
    target: AgentOnlyTarget = "agent"


class AgentPressKeyAction(BrowserPressKeyAction):
    target: AgentOnlyTarget = "agent"


class AgentScrollAction(BrowserScrollAction):
    target: AgentOnlyTarget = "agent"


class AgentScreenshotAction(BrowserScreenshotAction):
    target: AgentOnlyTarget = "agent"


SessionFreeBrowserAction = Annotated[
    BrowserOpenAction
    | AgentNavigateAction
    | AgentClickAction
    | AgentTypeAction
    | AgentTextAction
    | AgentJsAction
    | AgentPressKeyAction
    | AgentScrollAction
    | AgentScreenshotAction
    | BrowserTabsAction
    | BrowserSwitchTabAction
    | BrowserCloseTabAction
    | BrowserCloseAction,
    Field(discriminator="action"),
]


class BrowserSessionFreeInput(RootModel[SessionFreeBrowserAction]):
    """Exactly one browser action and only the fields used by that action (agent browser only)."""


class BrowserNoUserSessionTool(BrowserTool):
    description: str = BROWSER_SESSION_FREE_DESCRIPTION
    args_schema: type[BaseModel] = BrowserSessionFreeInput

    @property
    def tool_call_schema(self) -> type[BaseModel]:
        return BrowserSessionFreeInput

    def _parse_input(self, tool_input: str | dict, tool_call_id: str | None) -> dict[str, Any]:
        if not isinstance(tool_input, dict):
            raise ValueError("browser input must be an object")
        return BrowserSessionFreeInput.model_validate(tool_input).root.model_dump(exclude_none=True)


browser_session_free = BrowserNoUserSessionTool()
