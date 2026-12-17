"""foot 的 `requested_capabilities`：用户在输入框「/」里点名的插件 / MCP / CLI 及其本轮可用性。

只列名字、状态和用法，不展开任何正文（插件技能靠 `skill(load)` 取，MCP 定义靠 `tool_search` 取）。
不可用的条目写明原因，并让模型告诉用户、不要尝试调用：正文里的 chip 发送时不拦截（设计 5-⑨），
由这里告诉模型哪些不能用。

可用性口径：
- 插件：本轮宿主签发了它的绑定（`plugin_bindings`），用绑定上的 `skill_name` 加载；
- MCP 服务 / CLI：会话模式允许本地能力（`agent_tools_hidden_for_mode`），且出现在宿主索引里；
- MCP 工具：同上，且宿主 `describe` 能给出它的定义。
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any

from app.agent.services.ability_visibility import (
    CHAT_MODE_METADATA_KEY,
    FOCUS_HEAD_CTX_KEY,
    TASK_BUILDER_METADATA_KEY,
    TEAM_METADATA_KEY,
    agent_tools_hidden_for_mode,
)
from app.agent.services.mcp_adapter import mcp_gateway
from app.cli.gateway import cli_gateway
from app.mcp.constants import SERVER_QUERY_PREFIX
from app.mcp.naming import parse_mcp_tool_name
from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME, TOOL_SEARCH_TOOL_NAME

from .capability_contracts import (
    CAPABILITY_KIND_CLI,
    CAPABILITY_KIND_MCP_SERVER,
    CAPABILITY_KIND_MCP_TOOL,
    CAPABILITY_KIND_PLUGIN,
    CapabilityRef,
)
from .contracts import MessageRequest

#: 每轮最多列几项；超出的按出现顺序丢弃（输入框里不会正常出现这么多）。
REQUESTED_CAPABILITIES_MAX = 16
#: `tool_search` 取完整定义的前缀（与 `mcp_search._SELECT_PREFIX` 同值）。
MCP_SELECT_QUERY_PREFIX = "select:"

#: 不可用原因（写进 foot，供模型转述给用户）。
REASON_MODE_BLOCKED = "mode_blocked"
REASON_PLUGIN_NOT_BOUND = "plugin_not_enabled_for_this_turn"
REASON_NOT_AVAILABLE = "not_available"
REASON_HOST_UNAVAILABLE = "host_unavailable"
REASON_INVALID_NAME = "invalid_name"

REASON_TEXT: Mapping[str, str] = {
    REASON_MODE_BLOCKED: "the current conversation mode does not allow local MCP / CLI (Agent Lite / Complex only)",
    REASON_PLUGIN_NOT_BOUND: "the plugin is disabled, not installed, or not enabled for this conversation",
    REASON_NOT_AVAILABLE: "disabled, not trusted, blocked by policy, misconfigured, not installed, or has no tools",
    REASON_HOST_UNAVAILABLE: "the local host could not be reached to check it",
    REASON_INVALID_NAME: "the name is not a valid MCP tool name",
}

_INTRO = "The user explicitly referenced these capabilities with the composer's / menu:"
_UNAVAILABLE_GUIDE = (
    "For unavailable items, tell the user they cannot be used right now and why; do not try to call them "
    "or look for workarounds."
)


def _name(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)


def capability_mode_metadata(req: MessageRequest) -> dict[str, Any]:
    """按请求拼模式判断用的映射；`chat_mode` 取原值（Plan 必须在规整前判断）。"""
    return {
        CHAT_MODE_METADATA_KEY: req.chat_mode,
        TEAM_METADATA_KEY: req.team,
        TASK_BUILDER_METADATA_KEY: req.task_builder,
        FOCUS_HEAD_CTX_KEY: req.focus,
    }


def dedupe_capabilities(refs: Iterable[CapabilityRef] | None) -> list[CapabilityRef]:
    seen: set[tuple[str, str]] = set()
    out: list[CapabilityRef] = []
    for ref in refs or ():
        key = (ref.kind, ref.target)
        if key in seen:
            continue
        seen.add(key)
        out.append(ref)
        if len(out) >= REQUESTED_CAPABILITIES_MAX:
            break
    return out


@dataclass(frozen=True, slots=True)
class _Lookups:
    """本轮查到的宿主索引；None 表示没查（模式不允许 / 没点名这一类）或宿主不可达。"""

    local_blocked: bool
    mcp_servers: set[str] | None
    mcp_tools: set[str]
    cli_invocations: dict[str, str] | None


#: (是否可用, 写进 foot 的一行)。
_Entry = tuple[bool, str]


def _available(ref: CapabilityRef, usage: str) -> _Entry:
    return True, f"- {ref.kind} {_name(ref.target)}: available. {usage}"


def _unavailable(ref: CapabilityRef, reason: str) -> _Entry:
    return False, f"- {ref.kind} {_name(ref.target)}: unavailable ({reason}: {REASON_TEXT[reason]})."


def _plugin_entry(ref: CapabilityRef, req: MessageRequest) -> _Entry:
    binding = next((b for b in req.plugin_bindings or () if b.plugin_id == ref.target), None)
    if binding is None:
        return _unavailable(ref, REASON_PLUGIN_NOT_BOUND)
    skill = _name(binding.skill_name)
    return _available(ref, f'Load its Skill with skill(action="load", skill_name={skill}, action_name=...).')


def _server_entry(ref: CapabilityRef, servers: set[str] | None) -> _Entry:
    if servers is None:
        return _unavailable(ref, REASON_HOST_UNAVAILABLE)
    if ref.target not in servers:
        return _unavailable(ref, REASON_NOT_AVAILABLE)
    query = _name(f"{SERVER_QUERY_PREFIX}{ref.target} <keywords>")
    return _available(ref, f"Find its tools with {TOOL_SEARCH_TOOL_NAME}(query={query}).")


def _tool_entry(ref: CapabilityRef, described: set[str]) -> _Entry:
    if parse_mcp_tool_name(ref.target) is None:
        return _unavailable(ref, REASON_INVALID_NAME)
    if ref.target not in described:
        return _unavailable(ref, REASON_NOT_AVAILABLE)
    query = _name(f"{MCP_SELECT_QUERY_PREFIX}{ref.target}")
    usage = f"Get its definition with {TOOL_SEARCH_TOOL_NAME}(query={query}), "
    return _available(ref, f"{usage}then call it via {CALL_DEFERRED_TOOL_NAME}.")


def _cli_entry(ref: CapabilityRef, invocations: dict[str, str] | None) -> _Entry:
    if invocations is None:
        return _unavailable(ref, REASON_HOST_UNAVAILABLE)
    invocation = invocations.get(ref.target)
    if invocation is None:
        return _unavailable(ref, REASON_NOT_AVAILABLE)
    return _available(ref, f"Run it in the terminal tool as {_name(invocation)}.")


def _entry(ref: CapabilityRef, req: MessageRequest, found: _Lookups) -> _Entry:
    if ref.kind == CAPABILITY_KIND_PLUGIN:
        return _plugin_entry(ref, req)
    if found.local_blocked:
        return _unavailable(ref, REASON_MODE_BLOCKED)
    if ref.kind == CAPABILITY_KIND_MCP_SERVER:
        return _server_entry(ref, found.mcp_servers)
    if ref.kind == CAPABILITY_KIND_MCP_TOOL:
        return _tool_entry(ref, found.mcp_tools)
    return _cli_entry(ref, found.cli_invocations)


async def _lookups(req: MessageRequest, refs: list[CapabilityRef]) -> _Lookups:
    """只查点名用得上的索引：插件看绑定不问宿主；模式不允许时 MCP / CLI 一个都不查。"""
    if agent_tools_hidden_for_mode(capability_mode_metadata(req)):
        return _Lookups(local_blocked=True, mcp_servers=None, mcp_tools=set(), cli_invocations=None)
    kinds = {ref.kind for ref in refs}
    servers: set[str] | None = None
    if CAPABILITY_KIND_MCP_SERVER in kinds:
        index = await mcp_gateway().index(req.thread_id)
        servers = None if index is None else {str(item.get("name") or "") for item in index}
    tool_names = [r.target for r in refs if r.kind == CAPABILITY_KIND_MCP_TOOL and parse_mcp_tool_name(r.target)]
    described = await mcp_gateway().describe(req.thread_id, tool_names) if tool_names else []
    invocations: dict[str, str] | None = None
    if CAPABILITY_KIND_CLI in kinds:
        tools = await cli_gateway().index(req.thread_id)
        invocations = None if tools is None else {tool.name: tool.invocation or tool.name for tool in tools}
    return _Lookups(
        local_blocked=False,
        mcp_servers=servers,
        mcp_tools={str(item.get("name") or "") for item in described},
        cli_invocations=invocations,
    )


async def requested_capabilities_value(req: MessageRequest) -> str:
    """foot 的 `requested_capabilities` 取值；没有点名时为空串（该键不写）。"""
    refs = dedupe_capabilities(req.explicit_capabilities)
    if not refs:
        return ""
    found = await _lookups(req, refs)
    entries = [_entry(ref, req, found) for ref in refs]
    lines = [_INTRO, *(line for _, line in entries)]
    if not all(ok for ok, _ in entries):
        lines.append(_UNAVAILABLE_GUIDE)
    return "\n".join(lines)
