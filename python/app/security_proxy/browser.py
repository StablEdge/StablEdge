from __future__ import annotations

from typing import Any

from app.issues_gate.gate_thread import gate_thread_id, with_gate_thread
from app.tools.web_research_constants import (
    ROUTE_WEB_RESEARCH_FETCH,
    ROUTE_WEB_RESEARCH_SEARCH,
)

from .compat import loopback_client
from .errors import BrowserToolError, _extract_gateway_error
from .routes import (
    _ROUTE_BROWSER_TOOL_CLICK,
    _ROUTE_BROWSER_TOOL_CLOSE,
    _ROUTE_BROWSER_TOOL_CLOSE_TAB,
    _ROUTE_BROWSER_TOOL_FILL_GENERATED_PASSWORD,
    _ROUTE_BROWSER_TOOL_JS,
    _ROUTE_BROWSER_TOOL_LOGIN,
    _ROUTE_BROWSER_TOOL_LOGIN_CHOICE,
    _ROUTE_BROWSER_TOOL_LOGIN_SHARING,
    _ROUTE_BROWSER_TOOL_NAVIGATE,
    _ROUTE_BROWSER_TOOL_OPEN,
    _ROUTE_BROWSER_TOOL_PRESS_KEY,
    _ROUTE_BROWSER_TOOL_SCREENSHOT,
    _ROUTE_BROWSER_TOOL_SCROLL,
    _ROUTE_BROWSER_TOOL_SWITCH_TAB,
    _ROUTE_BROWSER_TOOL_TABS,
    _ROUTE_BROWSER_TOOL_TEXT,
    _ROUTE_BROWSER_TOOL_TYPE,
)


def _with_tab(payload: dict[str, Any], tab_id: str | None) -> dict[str, Any]:
    """`tab_id` 只在显式给出时进 payload，缺省由 Host 用当前活动标签。"""
    if tab_id:
        payload["tab_id"] = tab_id
    return payload


def _with_target(payload: dict[str, Any], target: str | None) -> dict[str, Any]:
    """动作的目标表面；仅 `user` 需要显式送到 Host，缺省 `agent`。

    读动作（text / screenshot）与写动作（click / type / js / press_key / navigate）共用；写动作只在工作区形态
    放开，岛形态由宿主返回 `BROWSER_USER_TAB_READONLY_SURFACE`。
    """
    if target and target != "agent":
        payload["target"] = target
    return payload


def _with_web_threads(payload: dict[str, Any]) -> dict[str, Any]:
    """联网读取带上判执行封顶用的 thread（Q315）：宿主在本机有已派出的外部任务时，缺 thread 会拒。

    没有作用域时不带 ``thread_id``，不发空串（宿主字段可选，缺省即「没带会话」）。
    """
    thread = gate_thread_id()
    if thread:
        payload["thread_id"] = thread
    else:
        payload.pop("thread_id", None)
    return with_gate_thread(payload)


class BrowserMixin:
    async def _browser_tool_call(self, route: str, payload: dict[str, Any], timeout: float) -> dict[str, Any]:
        async with loopback_client() as client:
            resp = await client.post(f"{self.base_url}{route}", json=payload, timeout=timeout)
            if resp.is_error:
                raise BrowserToolError(_extract_gateway_error(resp))
            return resp.json()

    async def browser_tool_open(
        self, *, thread_id: str, url: str, new_tab: bool = False, keep_alive: bool = False
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"thread_id": thread_id, "url": url}
        if new_tab:
            payload["new_tab"] = True
        if keep_alive:
            payload["keep_alive"] = True
        # 冷启动 Edge + 导航 + 等 load 可能接近 30 s，留足余量。
        return await self._browser_tool_call(_ROUTE_BROWSER_TOOL_OPEN, with_gate_thread(payload), timeout=60.0)

    async def browser_tool_navigate(self, *, thread_id: str, url: str, target: str | None = None) -> dict[str, Any]:
        return await self._browser_tool_call(
            _ROUTE_BROWSER_TOOL_NAVIGATE,
            with_gate_thread(_with_target({"thread_id": thread_id, "url": url}, target)),
            timeout=60.0,
        )

    async def browser_tool_click(
        self, *, thread_id: str, selector: str, tab_id: str | None = None, target: str | None = None
    ) -> dict[str, Any]:
        return await self._browser_tool_call(
            _ROUTE_BROWSER_TOOL_CLICK,
            with_gate_thread(_with_target(_with_tab({"thread_id": thread_id, "selector": selector}, tab_id), target)),
            timeout=35.0,
        )

    async def browser_tool_type(
        self, *, thread_id: str, selector: str, text: str, tab_id: str | None = None, target: str | None = None
    ) -> dict[str, Any]:
        payload = _with_tab({"thread_id": thread_id, "selector": selector, "text": text}, tab_id)
        return await self._browser_tool_call(
            _ROUTE_BROWSER_TOOL_TYPE, with_gate_thread(_with_target(payload, target)), timeout=35.0
        )

    async def browser_tool_press_key(
        self, *, thread_id: str, key: str, tab_id: str | None = None, target: str | None = None
    ) -> dict[str, Any]:
        return await self._browser_tool_call(
            _ROUTE_BROWSER_TOOL_PRESS_KEY,
            with_gate_thread(_with_target(_with_tab({"thread_id": thread_id, "key": key}, tab_id), target)),
            timeout=35.0,
        )

    async def browser_tool_scroll(
        self,
        *,
        thread_id: str,
        direction: str | None = None,
        amount: int | None = None,
        selector: str | None = None,
        tab_id: str | None = None,
        target: str | None = None,
    ) -> dict[str, Any]:
        args = {"direction": direction, "amount": amount, "selector": selector}
        payload = {"thread_id": thread_id, **{k: v for k, v in args.items() if v is not None}}
        return await self._browser_tool_call(
            _ROUTE_BROWSER_TOOL_SCROLL, with_gate_thread(_with_target(_with_tab(payload, tab_id), target)), timeout=35.0
        )

    async def browser_tool_get_text(
        self, *, thread_id: str, selector: str, tab_id: str | None = None, target: str | None = None
    ) -> dict[str, Any]:
        return await self._browser_tool_call(
            _ROUTE_BROWSER_TOOL_TEXT,
            with_gate_thread(_with_target(_with_tab({"thread_id": thread_id, "selector": selector}, tab_id), target)),
            timeout=35.0,
        )

    async def browser_tool_execute_js(
        self, *, thread_id: str, script: str, tab_id: str | None = None, target: str | None = None
    ) -> dict[str, Any]:
        return await self._browser_tool_call(
            _ROUTE_BROWSER_TOOL_JS,
            with_gate_thread(_with_target(_with_tab({"thread_id": thread_id, "script": script}, tab_id), target)),
            timeout=35.0,
        )

    async def browser_tool_screenshot(
        self, *, thread_id: str, tab_id: str | None = None, target: str | None = None
    ) -> dict[str, Any]:
        return await self._browser_tool_call(
            _ROUTE_BROWSER_TOOL_SCREENSHOT,
            with_gate_thread(_with_target(_with_tab({"thread_id": thread_id}, tab_id), target)),
            timeout=40.0,
        )

    async def browser_tool_tabs(self, *, thread_id: str) -> dict[str, Any]:
        return await self._browser_tool_call(
            _ROUTE_BROWSER_TOOL_TABS, with_gate_thread({"thread_id": thread_id}), timeout=10.0
        )

    async def browser_tool_switch_tab(self, *, thread_id: str, tab_id: str) -> dict[str, Any]:
        return await self._browser_tool_call(
            _ROUTE_BROWSER_TOOL_SWITCH_TAB, with_gate_thread({"thread_id": thread_id, "tab_id": tab_id}), timeout=10.0
        )

    async def browser_tool_close_tab(self, *, thread_id: str, tab_id: str | None = None) -> dict[str, Any]:
        return await self._browser_tool_call(
            _ROUTE_BROWSER_TOOL_CLOSE_TAB, with_gate_thread(_with_tab({"thread_id": thread_id}, tab_id)), timeout=15.0
        )

    async def browser_tool_close(self, *, thread_id: str, discard_profile: bool = False) -> dict[str, Any]:
        payload: dict[str, Any] = {"thread_id": thread_id}
        if discard_profile:
            payload["discard_profile"] = True
        return await self._browser_tool_call(_ROUTE_BROWSER_TOOL_CLOSE, with_gate_thread(payload), timeout=15.0)

    async def browser_tool_login_sharing(self, *, thread_id: str, enabled: bool, reason: str) -> dict[str, Any]:
        return await self._browser_tool_call(
            _ROUTE_BROWSER_TOOL_LOGIN_SHARING,
            with_gate_thread({"thread_id": thread_id, "enabled": enabled, "reason": reason}),
            timeout=30.0,
        )

    async def browser_tool_login_choice(self, *, thread_id: str, choice: str) -> dict[str, Any]:
        # 选了系统 Edge 时要复制并解密它的 Cookie 库，再重新加载页面。
        return await self._browser_tool_call(
            _ROUTE_BROWSER_TOOL_LOGIN_CHOICE,
            with_gate_thread({"thread_id": thread_id, "choice": choice}),
            timeout=60.0,
        )

    async def browser_tool_login(
        self,
        *,
        thread_id: str,
        domain: str,
        submit: bool,
        tab_id: str | None = None,
        username: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"thread_id": thread_id, "domain": domain, "submit": submit}
        if username:
            # 同站点有多个 agent 账号时指定用哪个；缺省由宿主判断（唯一账号直接用，多个返回待选）。
            payload["username"] = username
        return await self._browser_tool_call(
            _ROUTE_BROWSER_TOOL_LOGIN,
            with_gate_thread(_with_tab(payload, tab_id)),
            timeout=40.0,
        )

    async def browser_tool_fill_generated_password(
        self,
        *,
        thread_id: str,
        domain: str,
        username: str,
        password_selector: str,
        confirm_selector: str | None,
        tab_id: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "thread_id": thread_id,
            "domain": domain,
            "username": username,
            "password_selector": password_selector,
        }
        if confirm_selector:
            payload["confirm_selector"] = confirm_selector
        return await self._browser_tool_call(
            _ROUTE_BROWSER_TOOL_FILL_GENERATED_PASSWORD, with_gate_thread(_with_tab(payload, tab_id)), timeout=40.0
        )

    async def web_research_fetch(self, *, url: str, timeout_secs: int | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = _with_web_threads({"url": url})
        if timeout_secs is not None:
            payload["timeout_secs"] = timeout_secs
        async with loopback_client() as client:
            resp = await client.post(
                f"{self.base_url}{ROUTE_WEB_RESEARCH_FETCH}",
                json=payload,
                timeout=float(timeout_secs or 30) + 5.0,
            )
            if resp.is_error:
                raise BrowserToolError(_extract_gateway_error(resp))
            return resp.json()

    async def web_research_search(
        self,
        *,
        query: str,
        max_results: int | None = None,
        provider: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = _with_web_threads({"query": query})
        if max_results is not None:
            payload["max_results"] = max_results
        if provider is not None:
            payload["provider"] = provider
        async with loopback_client() as client:
            resp = await client.post(
                f"{self.base_url}{ROUTE_WEB_RESEARCH_SEARCH}",
                json=payload,
                timeout=35.0,
            )
            if resp.is_error:
                raise BrowserToolError(_extract_gateway_error(resp))
            return resp.json()
