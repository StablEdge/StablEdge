"""head 的 mode 键：周期内切换模式时相对周期起点的模式与工具差异。"""

from __future__ import annotations

from typing import Any

import pytest

from app.agent.context.context_cycle import mode_profile
from app.agent.prompts import PromptBuilder
from app.agent.prompts.core import SAFETY_GUARD
from app.agent.prompts.mode_head import mode_value, tool_changes
from app.plugins.pack_constants import PLUGIN_PACK_TOOL_NAME
from app.primitives.tools import StructuredTool

_AGENT = mode_profile({"chat_mode": "agent", "mode_signature": "agent:lite"})
_CHAT = {**_AGENT, "chat_mode": "chat", "mode_signature": "chat"}


def _tool(name: str, description: str) -> StructuredTool:
    async def _run(path: str) -> str:
        return path

    return StructuredTool.from_function(coroutine=_run, name=name, description=description)


_TOOLS = [
    _tool("pdf_read", "读取 PDF"),
    _tool("write_note", "写一条笔记\n第二行不进摘要"),
    _tool(PLUGIN_PACK_TOOL_NAME, "打包插件"),
]


class _Builder:
    def __init__(self) -> None:
        self.calls: list[tuple[dict[str, Any], list[str]]] = []

    async def build_mode_text(self, state, tools) -> str:
        self.calls.append((state, sorted(tool.name for tool in tools)))
        return f"<{state['chat_mode']} 角色与规则>"


def test_switching_to_agent_lists_new_tools_with_a_one_line_summary() -> None:
    changes = tool_changes(_TOOLS, frozen=_CHAT, live=_AGENT)
    assert (
        "Added (get the definition with `tool_search` first, then call via `call_deferred_tool`):\n"
        "- `write_note`: 写一条笔记"
    ) in changes
    assert "第二行" not in changes and "Unavailable" not in changes


def test_switching_to_chat_marks_write_tools_unavailable() -> None:
    changes = tool_changes(_TOOLS, frozen=_AGENT, live=_CHAT)
    assert changes.endswith("Unavailable in the current mode; calls will be rejected: `write_note`")
    assert "Added" not in changes


def test_plugin_studio_toggle_adds_plugin_pack() -> None:
    changes = tool_changes(_TOOLS, frozen=_AGENT, live={**_AGENT, "plugin_studio_enabled": True})
    assert f"- `{PLUGIN_PACK_TOOL_NAME}`: 打包插件" in changes


@pytest.mark.asyncio
async def test_same_mode_as_the_cycle_start_is_empty() -> None:
    builder = _Builder()
    assert await mode_value(builder, _TOOLS, frozen=_AGENT, live=dict(_AGENT)) == ""
    assert builder.calls == []


@pytest.mark.asyncio
async def test_mode_change_carries_the_live_role_rules_and_tool_changes() -> None:
    builder = _Builder()
    value = await mode_value(builder, _TOOLS, frozen=_AGENT, live=_CHAT)
    assert value.startswith("The current mode is Chat (read-only); system describes Agent mode. ")
    assert "<chat 角色与规则>" in value
    assert value.endswith("Unavailable in the current mode; calls will be rejected: `write_note`")
    assert builder.calls == [(_CHAT, ["pdf_read"])]


@pytest.mark.asyncio
async def test_mode_text_is_the_role_and_rules_without_the_safety_guard() -> None:
    text = await PromptBuilder().build_mode_text(dict(_CHAT), [])
    assert text.startswith("You are a **read-only** conversational assistant running as a desktop assistant")
    assert SAFETY_GUARD.strip() not in text


@pytest.mark.asyncio
async def test_plugin_studio_toggle_only_lists_tools() -> None:
    builder = _Builder()
    value = await mode_value(builder, _TOOLS, frozen=_AGENT, live={**_AGENT, "plugin_studio_enabled": True})
    assert value.startswith("The tool list is still the one from the start of the cycle")
    assert builder.calls == []
