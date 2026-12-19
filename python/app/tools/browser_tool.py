"""Unified browser automation tool backed by the Host-managed agent browser.

The agent browser is a background Edge process owned by the Host (one per
conversation, multiple tabs). It is invisible to the user; every action goes
through the Security Gateway ``/secure/browser_tool/*`` routes. click / type / js /
press_key / navigate / scroll also accept ``target="user"`` (the user's workspace browser
tab, see ``browser_user_write``).
"""

from __future__ import annotations

import json
import logging
from typing import Any
from uuid import uuid4

from pydantic import BaseModel

from app.agent.services.card_timeouts import CARD_CATEGORY_BROWSER
from app.agent.services.unattended_policy import current_unattended
from app.config import config
from app.primitives.tools import BaseTool
from app.runtime.context import browser_scope
from app.security_proxy import RustSecurityProxy
from app.tools import ack_unsupported, browser_login
from app.tools import browser_user_write as user_write
from app.tools.ask_user_tool import dispatch_and_wait
from app.tools.browser_actions import BrowserAction as BrowserAction  # 再导出：能力策略与测试从这里取
from app.tools.browser_actions import BrowserInput, ReadTarget
from app.tools.browser_constants import BROWSER_FAILURE_PREFIX, truncate_get_text_for_model
from app.tools.browser_description import build_browser_description
from app.tools.browser_user_read import render_user_page, surface_note
from app.tools.browser_user_write import tab_kwargs, target_kwargs
from app.tools.card_mirror_constants import LOGIN_STATE_QUESTION_ID

logger = logging.getLogger(__name__)


def _tid() -> str:
    # 并发子代理各自有独立 scope；父会话回落 thread_id。见 runtime.context。
    return browser_scope()


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


_tab_kwargs = tab_kwargs
_target_kwargs = target_kwargs

_CHOICE_EMBEDDED = "使用内置浏览器的登录态"
# 新版 Edge 的 v20（应用绑定加密）Cookie 无法解密，只有旧版加密的条目能导入，标签需如实告知。
_CHOICE_SYSTEM_EDGE = "使用本机 Edge 的登录态（仅旧版 Edge Cookie 可用）"
_CHOICE_SYSTEM_EDGE_LOCKED = "使用本机 Edge 的登录态（仅旧版 Edge Cookie 可用，需要先完全关闭 Edge）"
_CHOICE_NONE = "不使用登录态（以未登录身份访问）"


def _login_choice_options(prompt: dict[str, Any]) -> dict[str, str]:
    """询问卡选项（标签 → Host 的 `choice` 值），只列出确实可用的来源。"""
    options: dict[str, str] = {}
    if prompt.get("embedded"):
        options[_CHOICE_EMBEDDED] = "embedded"
    edge = prompt.get("system_edge")
    if edge == "available":
        options[_CHOICE_SYSTEM_EDGE] = "system_edge"
    elif edge == "locked":
        options[_CHOICE_SYSTEM_EDGE_LOCKED] = "system_edge"
    options[_CHOICE_NONE] = "none"
    return options


def _selected_label(answer: str) -> str:
    try:
        answers = json.loads(answer).get("answers") or []
        selected = answers[0].get("selected") or []
        return str(selected[0]) if selected else ""
    except (AttributeError, IndexError, TypeError, ValueError):
        return ""


async def _resolve_login_choice(prompt: dict[str, Any]) -> str:
    """「询问」模式下站点第一次打开：由 Host 弹卡问用户用哪份登录态，不经过模型（卡带 ``site`` 供待决面板镜像）。
    无人值守 / 超时 / 没选选项 / 前端画不了卡（frontend_unsupported）时本次按未登录继续、不记住，下次会再问。
    """
    site = str(prompt.get("site") or "该站点")
    if current_unattended.get():
        return f"{site} 的登录态需要用户选择，无人值守模式下本次以未登录身份访问。"
    options = _login_choice_options(prompt)
    question = {
        "id": LOGIN_STATE_QUESTION_ID,
        "question": (f"Agent 正在打开 {site}，要带上你的哪份登录态？选择会按站点记住，可在 设置 → 浏览器 中清除。"),
        "options": [{"label": label} for label in options],
        "allow_multiple": False,
        "site": site,
    }
    answer = await dispatch_and_wait(uuid4().hex, [question], timeout_category=CARD_CATEGORY_BROWSER)
    if unsupported := ack_unsupported.reply_if_marked(answer, card=LOGIN_STATE_QUESTION_ID, site=site):
        return unsupported
    choice = options.get(_selected_label(answer or ""))
    if choice is None:
        return f"用户未选择 {site} 的登录态，本次以未登录身份访问（下次打开会再问）。"
    try:
        result = await _proxy().browser_tool_login_choice(thread_id=_tid(), choice=choice)
        return str(result.get("message") or "")
    except Exception as e:
        logger.warning("apply login choice failed: %s", e)
        return f"应用 {site} 的登录态失败：{e}"


async def _with_login_choice(result: dict[str, Any], message: str) -> str:
    prompt = result.get("login_choice")
    if not isinstance(prompt, dict):
        return message
    return f"{message}\n登录态：{await _resolve_login_choice(prompt)}"


async def _browser_open(url: str, new_tab: bool = False, keep_alive: bool = False) -> str:
    """在 agent 浏览器里打开 URL。

    Args:
        url: 要访问的网页地址
        new_tab: True 时新开标签；False（默认）复用当前活动标签
        keep_alive: True 时让浏览器常驻，不再因空闲被回收。仅在后续步骤还要回到这个
            已登录/已填表的页面时才用——常驻会持续占用几百 MB 内存，且会挤占并发额度。
            置位后直到 close 才解除。
    """
    try:
        extra: dict[str, bool] = {"new_tab": True} if new_tab else {}
        if keep_alive:
            extra["keep_alive"] = True
        result = await _proxy().browser_tool_open(thread_id=_tid(), url=url, **extra)
    except Exception as e:
        return f"{BROWSER_FAILURE_PREFIX}打开失败: {e}"
    return await _with_login_choice(result, result.get("message") or f"已打开: {url}")


async def _browser_navigate(url: str, target: ReadTarget = "agent") -> str:
    """在当前活动标签导航到新 URL（target="user" 时导航用户的工作区标签）。"""
    try:
        result = await _proxy().browser_tool_navigate(thread_id=_tid(), url=url, **_target_kwargs(target))
    except Exception as e:
        return user_write.failure(target, "导航失败", e)
    return await _with_login_choice(result, result.get("message") or f"已导航: {url}")


async def _browser_click(selector: str, tab_id: str | None = None, target: ReadTarget = "agent") -> str:
    return await user_write.click(_proxy(), _tid(), selector, tab_id, target)


async def _browser_type(selector: str, text: str, tab_id: str | None = None, target: ReadTarget = "agent") -> str:
    return await user_write.type_text(_proxy(), _tid(), selector, text, tab_id, target)


async def _browser_press_key(key: str, tab_id: str | None = None, target: ReadTarget = "agent") -> str:
    return await user_write.press_key(_proxy(), _tid(), key, tab_id, target)


async def _browser_scroll(**options: Any) -> str:
    return await user_write.scroll(_proxy(), _tid(), **options)


async def _browser_screenshot(tab_id: str | None = None, target: ReadTarget = "agent") -> str:
    """截取页面截图（默认 agent 浏览器；target="user" 时截用户正在看的页面）。

    截图保存到会话目录；多模态模型下在本次工具结果之后自动附上图片块，否则配合 analyze_image 分析。
    """
    try:
        result = await _proxy().browser_tool_screenshot(
            thread_id=_tid(), **_tab_kwargs(tab_id), **_target_kwargs(target)
        )
        filename = result.get("file_name", "browser.jpg")
        filepath = result.get("path", "")
        size = result.get("file_size", 0)
        label = f"用户当前页面截图{surface_note(result)}" if target == "user" else "浏览器截图"
        return f"{label}已保存: {filename} ({size} bytes)\n路径: {filepath}"
    except Exception as e:
        return f"{BROWSER_FAILURE_PREFIX}浏览器截图失败: {e}"


async def _browser_get_text(selector: str = "body", tab_id: str | None = None, target: ReadTarget = "agent") -> str:
    """获取页面元素的文本内容。

    Args:
        selector: CSS 选择器（默认 'body' 获取全部可见文本）
        target: "agent"（默认）读 agent 浏览器；"user" 只读用户正在看的页面，
            返回附带该页面的标题与 URL
    """
    try:
        result = await _proxy().browser_tool_get_text(
            thread_id=_tid(), selector=selector, **_tab_kwargs(tab_id), **_target_kwargs(target)
        )
        text = truncate_get_text_for_model(result.get("text", ""))
        if target == "user":
            return render_user_page(result, text)
        return text
    except Exception as e:
        return f"{BROWSER_FAILURE_PREFIX}获取文本失败 '{selector}': {e}"


async def _browser_execute_js(script: str, tab_id: str | None = None, target: ReadTarget = "agent") -> str:
    return await user_write.execute_js(_proxy(), _tid(), script, tab_id, target)


async def _browser_tabs() -> str:
    """列出本对话 agent 浏览器的全部标签与当前活动标签。"""
    try:
        result = await _proxy().browser_tool_tabs(thread_id=_tid())
        tabs = result.get("tabs") or []
        active = result.get("active_tab")
        if not tabs:
            return "当前没有打开的标签（先用 open 打开网页）"
        lines = []
        for tab in tabs:
            marker = "*" if tab.get("tab_id") == active else " "
            lines.append(f"{marker} {tab.get('tab_id')}  {tab.get('url')}")
        return "标签列表（* 为活动标签）:\n" + "\n".join(lines)
    except Exception as e:
        return f"{BROWSER_FAILURE_PREFIX}获取标签列表失败: {e}"


async def _browser_switch_tab(tab_id: str) -> str:
    """切换活动标签。"""
    try:
        result = await _proxy().browser_tool_switch_tab(thread_id=_tid(), tab_id=tab_id)
        return result.get("message") or f"已切换到标签: {tab_id}"
    except Exception as e:
        return f"{BROWSER_FAILURE_PREFIX}切换标签失败: {e}"


async def _browser_close_tab(tab_id: str | None = None) -> str:
    """关闭一个标签（缺省关活动标签）。"""
    try:
        result = await _proxy().browser_tool_close_tab(thread_id=_tid(), **_tab_kwargs(tab_id))
        return result.get("message") or "标签已关闭"
    except Exception as e:
        return f"{BROWSER_FAILURE_PREFIX}关闭标签失败: {e}"


async def _browser_close() -> str:
    """关闭本对话的 agent 浏览器（全部标签），释放资源。"""
    try:
        result = await _proxy().browser_tool_close(thread_id=_tid())
        return result.get("message") or "浏览器已关闭"
    except Exception as e:
        return f"{BROWSER_FAILURE_PREFIX}关闭失败: {e}"


async def _browser_set_login_sharing(enabled: bool, reason: str) -> str:
    """切换「agent 浏览器共享用户登录态」开关（需用户安全确认）。"""
    try:
        result = await _proxy().browser_tool_login_sharing(thread_id=_tid(), enabled=enabled, reason=reason)
        return result.get("message") or ("已开启登录态共享" if enabled else "已关闭登录态共享")
    except Exception as e:
        return f"{BROWSER_FAILURE_PREFIX}切换登录态共享失败: {e}"


async def _browser_login(domain: str, **options: Any) -> str:
    """用保管箱里 agent 自有账号填登录表单（submit / tab_id / username 见 BrowserLoginAction，提示见 browser_login）。"""
    return await browser_login.login(_proxy(), _tid(), domain, **options)


async def _browser_fill_generated_password(
    domain: str,
    username: str,
    password_selector: str,
    confirm_selector: str | None = None,
    tab_id: str | None = None,
) -> str:
    """注册流程：Host 生成强随机密码填入密码框并存入保管箱（owner=agent）。"""
    try:
        result = await _proxy().browser_tool_fill_generated_password(
            thread_id=_tid(),
            domain=domain,
            username=username,
            password_selector=password_selector,
            confirm_selector=confirm_selector,
            **_tab_kwargs(tab_id),
        )
        return result.get("message") or f"已为 {domain} 生成并填入密码"
    except Exception as e:
        return f"{BROWSER_FAILURE_PREFIX}生成密码失败: {e}"


async def _dispatch_browser(**payload: object) -> str:
    action = payload.pop("action")
    handlers = {
        "open": _browser_open,
        "navigate": _browser_navigate,
        "click": _browser_click,
        "type": _browser_type,
        "text": _browser_get_text,
        "js": _browser_execute_js,
        "press_key": _browser_press_key,
        "scroll": _browser_scroll,
        "screenshot": _browser_screenshot,
        "tabs": _browser_tabs,
        "switch_tab": _browser_switch_tab,
        "close_tab": _browser_close_tab,
        "close": _browser_close,
        "set_login_sharing": _browser_set_login_sharing,
        "login": _browser_login,
        "fill_generated_password": _browser_fill_generated_password,
    }
    return await handlers[action](**payload)


class BrowserTool(BaseTool):
    name: str = "browser"
    description: str = build_browser_description()
    args_schema: type[BaseModel] = BrowserInput

    @property
    def tool_call_schema(self) -> type[BaseModel]:
        # BaseTool otherwise rebuilds RootModel as {"root": ...}, moving the
        # discriminator away from the tool's top-level action.
        return BrowserInput

    def _parse_input(self, tool_input: str | dict, tool_call_id: str | None) -> dict[str, Any]:
        if not isinstance(tool_input, dict):
            raise ValueError("browser input must be an object")
        return BrowserInput.model_validate(tool_input).root.model_dump(exclude_none=True)

    def _run(self, **payload: object) -> str:
        raise NotImplementedError("browser only supports async invocation")

    async def _arun(self, **payload: object) -> str:
        return await _dispatch_browser(**payload)


browser = BrowserTool()


ALL_BROWSER_TOOLS = [browser]
