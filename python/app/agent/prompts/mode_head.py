"""head 的 mode 键：周期内模式或插件工作台开关与周期起点不同时，写明当前模式与工具差异。

system 的模式段与工具列表在周期内沿用周期起点（`context_cycle.mode_profile`），
切换模式不改它们；本键给出当前模式的角色与规则，以及相对周期起点工具列表的增减。
与周期起点相同时取值为空，模型看到过本键就写清空。规则见方案 §8.2。

宿主能力（`host_capabilities`）同样在周期起点冻结：周期内宿主屏幕断开、恢复等变化不改 system 与工具列表，
只在本键里单列一行（与模式造成的增减分开）。恢复的工具能经延迟工具元工具取到时写 Added，
否则写「下一周期可用」。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

from app.agent.services.host_capability_policy import (
    HOST_CAPABILITIES_KEY,
    HOST_CAPABILITY_UNAVAILABLE,
    apply_host_capabilities,
    same_tool_capabilities,
)
from app.agent.services.mode_policy import MODE_CHAT, filter_tools_by_mode, filter_tools_by_vision
from app.agent.team.policy import filter_team_tools
from app.primitives.function_calling import convert_to_tool_schema
from app.primitives.tools import BaseTool
from app.tools.deferred_tool_constants import (
    CALL_DEFERRED_TOOL_NAME,
    DEFERRED_META_TOOL_NAMES,
    DEFERRED_TOOL_SUMMARIES,
    TOOL_SEARCH_TOOL_NAME,
)

if TYPE_CHECKING:
    from app.agent.prompts import PromptBuilder

_MODE_LABELS = {MODE_CHAT: "Chat (read-only)"}
_SUMMARY_LIMIT = 80


def _label(profile: Mapping[str, Any]) -> str:
    return _MODE_LABELS.get(str(profile.get("chat_mode")), "Agent")


def mode_unchanged(frozen: Mapping[str, Any], live: Mapping[str, Any]) -> bool:
    """模式、插件工作台开关与影响工具面的宿主能力都与周期起点相同：mode 键为空。"""
    return (
        frozen.get("chat_mode") == live.get("chat_mode")
        and bool(frozen.get("plugin_studio_enabled")) == bool(live.get("plugin_studio_enabled"))
        and same_tool_capabilities(frozen.get(HOST_CAPABILITIES_KEY), live.get(HOST_CAPABILITIES_KEY))
    )


def surface_tools(tools: list[BaseTool], profile: Mapping[str, Any]) -> dict[str, BaseTool]:
    """按 *profile* 过滤出的工具（含延迟工具），与 agent 节点 bind 前同一套过滤（含宿主能力）。"""
    visible = filter_tools_by_vision(
        filter_tools_by_mode(
            filter_team_tools(list(tools), {}),
            profile.get("chat_mode"),
            harness=bool(profile.get("harness")),
            plugin_studio_enabled=bool(profile.get("plugin_studio_enabled")),
        ),
        supports_multimodal=bool(profile.get("model_supports_vision")),
    )
    visible = apply_host_capabilities(visible, profile.get(HOST_CAPABILITIES_KEY))
    return {tool.name: tool for tool in visible}


def _summary(tool: BaseTool) -> str:
    summary = DEFERRED_TOOL_SUMMARIES.get(tool.name)
    if summary:
        return summary
    lines = (tool.description or "").strip().splitlines()
    text = lines[0].strip() if lines else ""
    return text if len(text) <= _SUMMARY_LIMIT else f"{text[:_SUMMARY_LIMIT]}…"


def _names(names: list[str]) -> str:
    return ", ".join(f"`{name}`" for name in names)


def _changed(before: dict[str, BaseTool], after: dict[str, BaseTool]) -> list[str]:
    return sorted(
        name
        for name in after
        if name in before
        and name not in DEFERRED_TOOL_SUMMARIES
        and convert_to_tool_schema(after[name]) != convert_to_tool_schema(before[name])
    )


def _capability_lines(tools: list[BaseTool], *, before: dict[str, BaseTool], after: dict[str, BaseTool]) -> list[str]:
    """宿主能力在周期内变化造成的增减（*before* 按当前模式 + 周期起点能力，*after* 按当前模式 + 当前能力）。"""
    reachable = DEFERRED_META_TOOL_NAMES <= {tool.name for tool in tools}
    added = [after[name] for name in sorted(after) if name not in before]
    changed = _changed(before, after)
    removed = sorted(name for name in before if name not in after)
    lines: list[str] = []
    if added and reachable:
        lines.append(
            f"Available again on this host (get the definition with `{TOOL_SEARCH_TOOL_NAME}` first, "
            f"then call via `{CALL_DEFERRED_TOOL_NAME}`):"
        )
        lines.extend(f"- `{tool.name}`: {_summary(tool)}" for tool in added)
    elif added:
        lines.append(f"Available again on this host from the next cycle: {_names([tool.name for tool in added])}")
    if changed and reachable:
        lines.append(
            f"Actions changed on this host (follow what `{TOOL_SEARCH_TOOL_NAME}` returns; "
            f"call via `{CALL_DEFERRED_TOOL_NAME}`; calls the host cannot serve are rejected with "
            f"{HOST_CAPABILITY_UNAVAILABLE}): {_names(changed)}"
        )
    elif changed:
        lines.append(
            f"Actions change on this host from the next cycle; until then calls the host cannot serve are rejected "
            f"with {HOST_CAPABILITY_UNAVAILABLE}: {_names(changed)}"
        )
    if removed:
        lines.append(
            f"Unavailable on this host right now; calls will be rejected with {HOST_CAPABILITY_UNAVAILABLE}: "
            f"{_names(removed)}"
        )
    return lines


def tool_changes(tools: list[BaseTool], *, frozen: Mapping[str, Any], live: Mapping[str, Any]) -> str:
    """当前模式相对周期起点工具列表的增减；延迟工具的定义本就经 tool_search 取，不算定义变化。

    先按「当前模式 + 周期起点能力」分出模式造成的增减，再单列宿主能力造成的增减。
    """
    before = surface_tools(tools, frozen)
    after = surface_tools(tools, {**live, HOST_CAPABILITIES_KEY: frozen.get(HOST_CAPABILITIES_KEY)})
    added = [after[name] for name in sorted(after) if name not in before]
    changed = _changed(before, after)
    removed = sorted(name for name in before if name not in after)
    capability_lines = _capability_lines(tools, before=after, after=surface_tools(tools, live))
    lines: list[str] = []
    if added:
        lines.append(
            f"Added (get the definition with `{TOOL_SEARCH_TOOL_NAME}` first, then call via `{CALL_DEFERRED_TOOL_NAME}`):"
        )
        lines.extend(f"- `{tool.name}`: {_summary(tool)}" for tool in added)
    if changed:
        lines.append(
            f"Parameter definitions changed (follow what `{TOOL_SEARCH_TOOL_NAME}` returns; call via `{CALL_DEFERRED_TOOL_NAME}`): "
            f"{_names(changed)}"
        )
    if removed:
        lines.append(f"Unavailable in the current mode; calls will be rejected: {_names(removed)}")
    lines.extend(capability_lines)
    if not lines:
        return ""
    header = "The tool list is still the one from the start of the cycle. Differences in the current mode:"
    return "\n".join([header, *lines])


async def mode_value(
    builder: PromptBuilder,
    tools: list[BaseTool],
    *,
    frozen: Mapping[str, Any],
    live: Mapping[str, Any],
) -> str:
    """本轮 mode 键的取值；*frozen* 是周期起点的 `mode_profile`，*live* 是本轮的。"""
    if mode_unchanged(frozen, live):
        return ""
    mode_changed = frozen.get("chat_mode") != live.get("chat_mode")
    parts: list[str] = []
    if mode_changed:
        text = await builder.build_mode_text(dict(live), list(surface_tools(tools, live).values()))
        parts.append(
            f"The current mode is {_label(live)}; system describes {_label(frozen)} mode. "
            f"The role and rules below replace the mode role and mode rules in system until this key changes again:\n\n{text}"
        )
    changes = tool_changes(tools, frozen=frozen, live=live)
    if changes:
        parts.append(changes)
    return "\n\n".join(parts)
