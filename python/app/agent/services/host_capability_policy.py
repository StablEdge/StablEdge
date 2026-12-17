"""按宿主能力隐藏工具：宿主做不到的工具与浏览器动作在 bind 时就不给模型，执行层按实时能力再拒一次。

宿主每轮在 ``MessageRequest.host_capabilities`` 下发能力快照（Rust ``request::sidecar_payload::SidecarCapabilities``），
字段每次都带：机器层 ``screen_capture``、``agent_browser``、``desktop_notify``、``browser_user_session``，
账号层 ``enterprise_context``（个人身份下不可用，企业专属工具随之隐藏，Q-305）。
本模块只认字段值，不看宿主是图形版还是纯终端、也不看账号本身：

- 整个快照缺失（旧宿主）或缺某个字段：按 ``available``，与接入前行为一致。
- 字段值不认识（以后宿主加了新状态）：按不可用。

周期管线里，能力在周期起点随 ``mode_profile`` 冻结，system 与工具列表按冻结值生成；周期内能力变化写进
head 的 mode 键（``prompts.mode_head``），执行层（``tool_execution``）按实时值拒绝，返回
:data:`HOST_CAPABILITY_UNAVAILABLE`。规则见 ``docs/error-codes.md`` §75。
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

from app.agent.team_hooks import SHARE_TOOL_NAME
from app.primitives.tools import BaseTool
from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME

#: state / config metadata / ``mode_profile`` 里存能力快照的键，同 ``MessageRequest.host_capabilities``。
HOST_CAPABILITIES_KEY = "host_capabilities"
#: 执行层按实时能力拒绝时的错误码。
HOST_CAPABILITY_UNAVAILABLE = "HOST_CAPABILITY_UNAVAILABLE"

SCREEN_CAPTURE = "screen_capture"
AGENT_BROWSER = "agent_browser"
DESKTOP_NOTIFY = "desktop_notify"
BROWSER_USER_SESSION = "browser_user_session"
#: 账号层：当前登录有没有企业（个人身份为 ``unavailable``）。旧宿主不带，按可用。
ENTERPRISE_CONTEXT = "enterprise_context"
#: 宿主每次都下发的全部字段。
CAPABILITY_FIELDS: tuple[str, ...] = (
    SCREEN_CAPTURE,
    AGENT_BROWSER,
    DESKTOP_NOTIFY,
    BROWSER_USER_SESSION,
    ENTERPRISE_CONTEXT,
)

#: 线上取值（Rust 枚举的 snake_case）。只有 ``available`` 算可用。
AVAILABLE = "available"
UNAVAILABLE = "unavailable"
NO_DISPLAY = "no_display"
NO_PERMISSION = "no_permission"
UNSUPPORTED = "unsupported"
NO_SESSION = "no_session"

SCREENSHOT_TOOL_NAME = "take_screenshot"
BROWSER_TOOL_NAME = "browser"
#: browser 工具按 ``action`` 判别；``target="user"`` 指用户自己的标签页（同 ``browser_user_write.TARGET_USER``）。
BROWSER_ACTION_FIELD = "action"
BROWSER_TARGET_FIELD = "target"
BROWSER_TARGET_USER = "user"
#: 带 ``target`` 字段的动作：``target="user"`` 时要用户标签。
BROWSER_TARGET_ACTIONS: tuple[str, ...] = (
    "navigate",
    "click",
    "type",
    "text",
    "js",
    "press_key",
    "scroll",
    "screenshot",
)

#: 整个工具依赖的能力。企业专属工具往这里加一行 ``ENTERPRISE_CONTEXT`` 即可。
TOOL_REQUIREMENTS: dict[str, str] = {
    SCREENSHOT_TOOL_NAME: SCREEN_CAPTURE,
    BROWSER_TOOL_NAME: AGENT_BROWSER,
    SHARE_TOOL_NAME: ENTERPRISE_CONTEXT,
}
#: browser 里额外依赖用户标签 / 内嵌登录态的动作（共享登录态、保管箱登录与注册都写内嵌浏览器的 Cookie）。
BROWSER_ACTION_REQUIREMENTS: dict[str, str] = {
    "set_login_sharing": BROWSER_USER_SESSION,
    "login": BROWSER_USER_SESSION,
    "fill_generated_password": BROWSER_USER_SESSION,
}
#: ``target="user"`` 依赖的能力。
BROWSER_USER_TARGET_REQUIREMENT = BROWSER_USER_SESSION
#: 会改变工具面的能力字段（``desktop_notify`` 目前没有工具依赖它，不影响工具列表）。
TOOL_CAPABILITY_FIELDS: tuple[str, ...] = tuple(
    dict.fromkeys([*TOOL_REQUIREMENTS.values(), *BROWSER_ACTION_REQUIREMENTS.values(), BROWSER_USER_TARGET_REQUIREMENT])
)

_REASONS: dict[tuple[str, str], str] = {
    (SCREEN_CAPTURE, NO_DISPLAY): "the host has no screen (no interactive desktop session, SSH, or no monitor)",
    (SCREEN_CAPTURE, NO_PERMISSION): "the operating system does not let the host capture the screen",
    (SCREEN_CAPTURE, UNSUPPORTED): "this host version cannot capture the screen on this platform",
    (AGENT_BROWSER, UNAVAILABLE): "this host has no agent browser",
    (BROWSER_USER_SESSION, UNAVAILABLE): (
        "this host has no user browser tabs or in-app login state "
        '(target="user", set_login_sharing, login and fill_generated_password)'
    ),
    (ENTERPRISE_CONTEXT, UNAVAILABLE): (
        "the signed-in account is a personal account that belongs to no company, so there are no colleagues"
    ),
}


def normalize(raw: Any) -> dict[str, str]:
    """能力快照 → 全部字段的取值。快照不是对象或缺字段按 ``available``；不认识的值原样保留（按不可用）。"""
    source: Mapping[str, Any] = raw if isinstance(raw, Mapping) else {}
    result: dict[str, str] = {}
    for name in CAPABILITY_FIELDS:
        value = source.get(name, AVAILABLE)
        result[name] = value if isinstance(value, str) else str(value)
    return result


def is_available(capabilities: Mapping[str, str], name: str) -> bool:
    return capabilities.get(name, AVAILABLE) == AVAILABLE


def same_tool_capabilities(frozen: Any, live: Any) -> bool:
    """两份快照对工具面的影响相同（只比可用与否，不比不可用的原因）。"""
    before, after = normalize(frozen), normalize(live)
    return all(is_available(before, name) == is_available(after, name) for name in TOOL_CAPABILITY_FIELDS)


def reason(name: str, value: str) -> str:
    """某项能力不可用的原因（给模型看）。"""
    return _REASONS.get((name, value), f"host capability {name} is {value!r}")


def _session_free_browser() -> BaseTool:
    from app.tools.browser_session_free import browser_session_free

    return browser_session_free


def apply_host_capabilities(tools: Iterable[BaseTool], raw: Any) -> list[BaseTool]:
    """去掉宿主做不到的工具；没有用户标签 / 内嵌登录态时把 browser 换成不含这些动作的同名变体。"""
    capabilities = normalize(raw)
    result: list[BaseTool] = []
    for tool in tools:
        required = TOOL_REQUIREMENTS.get(tool.name)
        if required is not None and not is_available(capabilities, required):
            continue
        if tool.name == BROWSER_TOOL_NAME and not is_available(capabilities, BROWSER_USER_SESSION):
            tool = _session_free_browser()
        result.append(tool)
    return result


def _browser_requirement(tool_input: Mapping[str, Any]) -> tuple[str, str] | None:
    """browser 调用额外依赖的能力与给模型看的动作描述；不依赖时为 None。"""
    action = str(tool_input.get(BROWSER_ACTION_FIELD) or "")
    required = BROWSER_ACTION_REQUIREMENTS.get(action)
    if required is not None:
        return required, f"`{BROWSER_TOOL_NAME}` action `{action}`"
    if tool_input.get(BROWSER_TARGET_FIELD) == BROWSER_TARGET_USER:
        return BROWSER_USER_TARGET_REQUIREMENT, f'`{BROWSER_TOOL_NAME}` action `{action}` with target="user"'
    return None


def host_capability_block(tool_name: str, tool_input: Any, metadata: Mapping[str, Any]) -> str | None:
    """按 *metadata* 里的实时能力判断这次调用宿主做不做得到；做不到返回给模型的错误，做得到返回 None。"""
    name, arguments = tool_name, tool_input if isinstance(tool_input, Mapping) else {}
    if name == CALL_DEFERRED_TOOL_NAME:
        name = str(arguments.get("name") or "")
        inner = arguments.get("arguments")
        arguments = inner if isinstance(inner, Mapping) else {}
    capabilities = normalize(metadata.get(HOST_CAPABILITIES_KEY))
    required = TOOL_REQUIREMENTS.get(name)
    subject = f"`{name}`"
    if required is None or is_available(capabilities, required):
        browser_need = _browser_requirement(arguments) if name == BROWSER_TOOL_NAME else None
        if browser_need is None or is_available(capabilities, browser_need[0]):
            return None
        required, subject = browser_need
    return (
        f"Error: {HOST_CAPABILITY_UNAVAILABLE}: {subject} is not available on this host right now: "
        f"{reason(required, capabilities[required])}. Do not retry it; if the task needs it, tell the user."
    )
