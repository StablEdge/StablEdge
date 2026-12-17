"""``browser`` 工具的参数模型：每个动作一个 pydantic 模型，按 ``action`` 区分（从 ``browser_tool`` 拆出）。

只放参数定义，不做任何调用；执行在 :mod:`app.tools.browser_tool`。``browser_session_free`` 在这些模型上
收窄出无用户会话的变体。写入用户标签的几个动作（click / type / js / press_key / scroll）定义在
:mod:`app.tools.browser_user_write`。
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, RootModel

from app.tools.browser_user_write import (
    BrowserClickAction,
    BrowserJsAction,
    BrowserPressKeyAction,
    BrowserScrollAction,
    BrowserTarget,
    BrowserTypeAction,
)

ReadTarget = BrowserTarget
"""Which surface an action looks at / acts on.

``agent`` (default) is the background agent browser. ``user`` is whatever page the
user is currently looking at; the Host maps it to the current form factor. Reads work
in both forms; writes (click / type / js / press_key / navigate / scroll) only in the
workspace form. Tab / session management and login actions have no ``target`` field.
"""


class _BrowserAction(BaseModel):
    model_config = ConfigDict(extra="forbid")


class BrowserOpenAction(_BrowserAction):
    action: Literal["open"]
    url: str
    new_tab: bool = False
    keep_alive: bool = False


class BrowserNavigateAction(_BrowserAction):
    action: Literal["navigate"]
    url: str
    target: ReadTarget = "agent"


class BrowserTextAction(_BrowserAction):
    action: Literal["text"]
    selector: str = "body"
    tab_id: str | None = None
    target: ReadTarget = "agent"


class BrowserScreenshotAction(_BrowserAction):
    action: Literal["screenshot"]
    tab_id: str | None = None
    target: ReadTarget = "agent"


class BrowserTabsAction(_BrowserAction):
    action: Literal["tabs"]


class BrowserSwitchTabAction(_BrowserAction):
    action: Literal["switch_tab"]
    tab_id: str


class BrowserCloseTabAction(_BrowserAction):
    action: Literal["close_tab"]
    tab_id: str | None = None


class BrowserCloseAction(_BrowserAction):
    action: Literal["close"]


class BrowserSetLoginSharingAction(_BrowserAction):
    action: Literal["set_login_sharing"]
    enabled: bool
    reason: str


class BrowserLoginAction(_BrowserAction):
    action: Literal["login"]
    domain: str
    username: str | None = None
    submit: bool = True
    tab_id: str | None = None


class BrowserFillGeneratedPasswordAction(_BrowserAction):
    action: Literal["fill_generated_password"]
    domain: str
    username: str
    password_selector: str
    confirm_selector: str | None = None
    tab_id: str | None = None


BrowserAction = Annotated[
    BrowserOpenAction
    | BrowserNavigateAction
    | BrowserClickAction
    | BrowserTypeAction
    | BrowserTextAction
    | BrowserJsAction
    | BrowserPressKeyAction
    | BrowserScrollAction
    | BrowserScreenshotAction
    | BrowserTabsAction
    | BrowserSwitchTabAction
    | BrowserCloseTabAction
    | BrowserCloseAction
    | BrowserSetLoginSharingAction
    | BrowserLoginAction
    | BrowserFillGeneratedPasswordAction,
    Field(discriminator="action"),
]


class BrowserInput(RootModel[BrowserAction]):
    """Exactly one browser action and only the fields used by that action."""
