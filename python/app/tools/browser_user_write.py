"""browser 工具里可作用于用户标签的写动作：click / type / js / press_key / scroll（navigate 的 target 见 browser_tool）。

``target="agent"``（默认）照旧操作后台 agent 浏览器；``target="user"`` 由宿主操作用户正在看的编辑区内嵌
浏览器标签（只在工作区形态放开，岛形态宿主返回 ``BROWSER_USER_TAB_READONLY_SURFACE``）。

用户标签上的失败一律把宿主的 ``CODE: 说明`` 原样返回给模型（不加前缀），提示词据此判断
``USER_TOOK_OVER`` / ``AGENT_STOPPED_BY_USER`` 要停下、``PAGE_CHANGED`` 要先读再写（错误码表见
``docs/error-codes.md`` §33）。

处理函数由 browser_tool 传入 proxy 与浏览器 scope，自身不取全局状态。
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.security_proxy import RustSecurityProxy
from app.tools.browser_constants import BROWSER_FAILURE_PREFIX

BrowserTarget = Literal["agent", "user"]
"""浏览器动作作用的表面：``agent`` 后台浏览器（默认），``user`` 用户正在看的页面。"""

TARGET_USER = "user"


def target_kwargs(target: BrowserTarget) -> dict[str, str]:
    """只在 ``user`` 时把 target 送给宿主，缺省即 agent。"""
    return {"target": TARGET_USER} if target == TARGET_USER else {}


def tab_kwargs(tab_id: str | None) -> dict[str, str]:
    """Only forward ``tab_id`` when the model set it; Host defaults to the active tab."""
    return {"tab_id": tab_id} if tab_id else {}


class _WriteAction(BaseModel):
    model_config = ConfigDict(extra="forbid")


class BrowserClickAction(_WriteAction):
    action: Literal["click"]
    selector: str
    tab_id: str | None = None
    target: BrowserTarget = "agent"


class BrowserTypeAction(_WriteAction):
    action: Literal["type"]
    selector: str
    text: str
    tab_id: str | None = None
    target: BrowserTarget = "agent"


class BrowserJsAction(_WriteAction):
    action: Literal["js"]
    script: str
    tab_id: str | None = None
    target: BrowserTarget = "agent"


class BrowserPressKeyAction(_WriteAction):
    action: Literal["press_key"]
    key: str
    tab_id: str | None = None
    target: BrowserTarget = "agent"


ScrollDirection = Literal["up", "down", "left", "right", "top", "bottom"]
"""滚动方向；``top`` / ``bottom`` 直接滚到顶 / 底。"""


class BrowserScrollAction(_WriteAction):
    """只给 ``selector``：把元素滚到视口中央；给 ``direction``：滚动页面（有 ``selector`` 时滚该容器）。"""

    action: Literal["scroll"]
    direction: ScrollDirection | None = None
    amount: int | None = Field(default=None, ge=1, le=100_000, description="Pixels; default about one screen")
    selector: str | None = None
    tab_id: str | None = None
    target: BrowserTarget = "agent"


def failure(target: BrowserTarget, prefix: str, error: Exception) -> str:
    """用户标签的失败原样透传宿主错误（``CODE: 说明``）；agent 浏览器带失败前缀 + 中文前缀，工具卡判为失败。"""
    return str(error) if target == TARGET_USER else f"{BROWSER_FAILURE_PREFIX}{prefix}: {error}"


def _message(result: dict[str, Any], fallback: str) -> str:
    return str(result.get("message") or fallback)


async def click(
    proxy: RustSecurityProxy, tid: str, selector: str, tab_id: str | None = None, target: BrowserTarget = "agent"
) -> str:
    """点击页面上匹配 CSS 选择器的元素。"""
    try:
        result = await proxy.browser_tool_click(
            thread_id=tid, selector=selector, **tab_kwargs(tab_id), **target_kwargs(target)
        )
        return _message(result, f"已点击: {selector}")
    except Exception as e:
        return failure(target, f"点击失败 '{selector}'", e)


async def type_text(
    proxy: RustSecurityProxy,
    tid: str,
    selector: str,
    text: str,
    tab_id: str | None = None,
    target: BrowserTarget = "agent",
) -> str:
    """在页面输入框中输入文字。"""
    try:
        result = await proxy.browser_tool_type(
            thread_id=tid, selector=selector, text=text, **tab_kwargs(tab_id), **target_kwargs(target)
        )
        return _message(result, f"已在 '{selector}' 中输入")
    except Exception as e:
        return failure(target, f"输入失败 '{selector}'", e)


async def execute_js(
    proxy: RustSecurityProxy, tid: str, script: str, tab_id: str | None = None, target: BrowserTarget = "agent"
) -> str:
    """在页面中执行 JavaScript；用户标签的返回值已由宿主脱敏。"""
    try:
        result = await proxy.browser_tool_execute_js(
            thread_id=tid, script=script, **tab_kwargs(tab_id), **target_kwargs(target)
        )
    except Exception as e:
        return failure(target, "JS 执行失败", e)
    text = f"JS 执行结果: {result.get('text', '')}"
    return f"{result['message']}\n{text}" if target == TARGET_USER and result.get("message") else text


async def press_key(
    proxy: RustSecurityProxy, tid: str, key: str, tab_id: str | None = None, target: BrowserTarget = "agent"
) -> str:
    """按一个键：Enter / Tab / Escape / Backspace / Delete / 四个方向键 / Home / End / PageUp / PageDown /
    Space，或单个字符（字母、数字、标点、中文等）。不认识的键宿主报 ``BROWSER_KEY_UNSUPPORTED``。"""
    try:
        result = await proxy.browser_tool_press_key(
            thread_id=tid, key=key, **tab_kwargs(tab_id), **target_kwargs(target)
        )
        return _message(result, f"已按键: {key}")
    except Exception as e:
        return failure(target, f"按键失败 '{key}'", e)


async def scroll(
    proxy: RustSecurityProxy,
    tid: str,
    direction: str | None = None,
    amount: int | None = None,
    selector: str | None = None,
    tab_id: str | None = None,
    target: BrowserTarget = "agent",
) -> str:
    """滚动页面或容器，或把元素滚进视口；返回滚动后的位置。参数由宿主校验。"""
    try:
        args = {"direction": direction, "amount": amount, "selector": selector}
        result = await proxy.browser_tool_scroll(
            thread_id=tid,
            **{k: v for k, v in args.items() if v is not None},
            **tab_kwargs(tab_id),
            **target_kwargs(target),
        )
    except Exception as e:
        return failure(target, "滚动失败", e)
    message = _message(result, "已滚动")
    text = result.get("text")
    return f"{message}\n{text}" if text else message


__all__ = [
    "BrowserClickAction",
    "BrowserJsAction",
    "BrowserPressKeyAction",
    "BrowserScrollAction",
    "BrowserTarget",
    "BrowserTypeAction",
    "TARGET_USER",
    "click",
    "execute_js",
    "failure",
    "press_key",
    "scroll",
    "tab_kwargs",
    "target_kwargs",
    "type_text",
]
