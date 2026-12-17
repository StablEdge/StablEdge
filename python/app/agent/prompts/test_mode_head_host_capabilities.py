"""head 的 mode 键：周期内宿主能力变化（与模式变化分开列，恢复时能补上写 Added，补不上写下一周期可用）。"""

from __future__ import annotations

from typing import Any

import pytest

from app.agent.context.context_cycle import mode_profile
from app.agent.prompts.mode_head import mode_unchanged, mode_value, tool_changes
from app.agent.services.host_capability_policy import (
    AVAILABLE,
    BROWSER_USER_SESSION,
    CAPABILITY_FIELDS,
    DESKTOP_NOTIFY,
    HOST_CAPABILITIES_KEY,
    HOST_CAPABILITY_UNAVAILABLE,
    SCREEN_CAPTURE,
)
from app.plugins.pack_constants import PLUGIN_PACK_TOOL_NAME
from app.primitives.tools import StructuredTool
from app.tools.browser_tool import browser
from app.tools.deferred_tools import make_deferred_meta_tools
from app.tools.screenshot_tool import take_screenshot

_ALL = {name: AVAILABLE for name in CAPABILITY_FIELDS}
_NO_SCREEN = {**_ALL, SCREEN_CAPTURE: "no_display"}


def _profile(capabilities: dict[str, str] | None) -> dict[str, Any]:
    return mode_profile({"chat_mode": "agent", "mode_signature": "agent:lite", HOST_CAPABILITIES_KEY: capabilities})


def _tool(name: str, description: str) -> StructuredTool:
    async def _run(path: str) -> str:
        return path

    return StructuredTool.from_function(coroutine=_run, name=name, description=description)


_BASE = [_tool("pdf_read", "读取 PDF"), _tool(PLUGIN_PACK_TOOL_NAME, "打包插件"), take_screenshot, browser]
_TOOLS = _BASE + make_deferred_meta_tools(_BASE)


class _Builder:
    def __init__(self) -> None:
        self.calls: list[Any] = []

    async def build_mode_text(self, state, tools) -> str:
        self.calls.append(state)
        return "<mode>"


def test_capabilities_only_count_when_they_change_the_tool_surface() -> None:
    assert mode_unchanged(_profile(_ALL), _profile({**_ALL, DESKTOP_NOTIFY: "no_session"}))
    assert mode_unchanged(_profile(_NO_SCREEN), _profile({**_ALL, SCREEN_CAPTURE: "no_permission"}))
    assert not mode_unchanged(_profile(_ALL), _profile(_NO_SCREEN))
    # 接入前开的周期（基线里没有能力）对上旧宿主（没下发能力）：不算变化。
    legacy = mode_profile({"chat_mode": "agent", "mode_signature": "agent:lite"})
    assert HOST_CAPABILITIES_KEY not in legacy
    assert mode_unchanged(legacy, _profile(None))


@pytest.mark.asyncio
async def test_lost_screen_is_listed_on_its_own_line() -> None:
    builder = _Builder()
    value = await mode_value(builder, _TOOLS, frozen=_profile(_ALL), live=_profile(_NO_SCREEN))
    assert value.startswith("The tool list is still the one from the start of the cycle")
    assert value.endswith(
        f"Unavailable on this host right now; calls will be rejected with {HOST_CAPABILITY_UNAVAILABLE}: "
        "`take_screenshot`"
    )
    assert "Unavailable in the current mode" not in value
    assert builder.calls == []


def test_recovered_screen_is_added_when_the_meta_tools_can_reach_it() -> None:
    changes = tool_changes(_TOOLS, frozen=_profile(_NO_SCREEN), live=_profile(_ALL))
    assert (
        "Available again on this host (get the definition with `tool_search` first, then call via "
        "`call_deferred_tool`):\n- `take_screenshot`: "
    ) in changes
    assert "next cycle" not in changes


def test_recovered_screen_waits_for_the_next_cycle_without_meta_tools() -> None:
    changes = tool_changes(_BASE, frozen=_profile(_NO_SCREEN), live=_profile(_ALL))
    assert changes.endswith("Available again on this host from the next cycle: `take_screenshot`")
    assert "Available again on this host (get" not in changes


def test_mode_and_capability_changes_are_listed_separately() -> None:
    live = {**_profile(_NO_SCREEN), "plugin_studio_enabled": True}
    changes = tool_changes(_TOOLS, frozen=_profile(_ALL), live=live)
    lines = changes.splitlines()
    assert f"- `{PLUGIN_PACK_TOOL_NAME}`: 打包插件" in lines
    assert lines[-1].startswith("Unavailable on this host right now")
    assert "`take_screenshot`" not in "\n".join(lines[:-1])


def test_lost_user_session_changes_the_browser_actions() -> None:
    changes = tool_changes(_TOOLS, frozen=_profile(_ALL), live=_profile({**_ALL, BROWSER_USER_SESSION: "unavailable"}))
    assert "Actions changed on this host" in changes and changes.endswith("`browser`")
    assert "Parameter definitions changed" not in changes


@pytest.mark.asyncio
async def test_unchanged_capabilities_keep_the_key_empty() -> None:
    builder = _Builder()
    assert await mode_value(builder, _TOOLS, frozen=_profile(_NO_SCREEN), live=_profile(dict(_NO_SCREEN))) == ""
    assert builder.calls == []
