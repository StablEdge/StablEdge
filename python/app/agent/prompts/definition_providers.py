"""head 键的提供者（方案 §6）：每个键由一个提供者算出本轮的值，并声明哪些事件会让它变化。

- 轮初（`TURN_START`）由 `prepare_invocation` 算全部提供者，比较后写进用户消息 head；
- 轮内事件（如 `TOOL_PATHS`：工具读写了路径）只重算订阅它的提供者，值变了就写成
  `<definition-reminder>` 追加在触发它的工具结果末尾。

提供者的 *ctx* 是一个普通映射，各提供者按自己需要的字段取值；取值可以是同步或异步的。
"""

from __future__ import annotations

import inspect
import json
from collections.abc import Awaitable, Callable, Iterable, Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from app.agent.prompts.definition_keys import HEAD_SKILLS
from app.agent.prompts.skill_prompt_constants import (
    OTHER_TOOLS_SENTENCE,
    PATH_SKILLS_INTRO,
    RECOMMENDED_TOOLS_SENTENCE,
    skill_load_line,
)
from app.agent.services.tool_call_utils import file_paths_from_input
from app.agent.services.tool_protocol import render_tool_allowlist_name, unwrap_deferred_call
from app.llm.proxy.tool_call import history_call_args

if TYPE_CHECKING:
    from app.skills.registry import SkillRegistry

#: 每轮开始时算一次。
TURN_START = "turn_start"
#: 工具执行后，本批调用读写了文件路径。
TOOL_PATHS = "tool_paths"

ProviderValue = str | None


class SkipValue(Exception):
    """提供者取值时才发现本轮不该出值（如宿主拒绝或不可用）：与 ``applies`` 为假同义，模型看到的保持原样。

    区别于取值为空（= 已清空）：取不到数时写空会被当成「计数归零」。
    """


@dataclass(frozen=True, slots=True)
class HeadProvider:
    key: str
    compute: Callable[[Mapping[str, Any]], ProviderValue | Awaitable[ProviderValue]]
    events: frozenset[str] = frozenset({TURN_START})
    #: 本轮是否适用；不适用时不出值，模型看到的保持原样（区别于取值为空 = 已清空）。
    applies: Callable[[Mapping[str, Any]], bool] | None = None


async def compute_values(
    providers: Iterable[HeadProvider],
    event: str,
    ctx: Mapping[str, Any],
) -> dict[str, ProviderValue]:
    """订阅 *event* 且本轮适用的提供者的取值，按提供者顺序。"""
    values: dict[str, ProviderValue] = {}
    for provider in providers:
        if event not in provider.events or (provider.applies is not None and not provider.applies(ctx)):
            continue
        try:
            value = provider.compute(ctx)
            values[provider.key] = await value if inspect.isawaitable(value) else value
        except SkipValue:
            continue
    return values


# --- skills ---------------------------------------------------------------


def path_activated_skills(
    registry: SkillRegistry | None,
    active: Iterable[str],
    *,
    explicit: Iterable[str] = (),
    invoked: Iterable[str] = (),
) -> list[str]:
    """按路径激活、还没加载的技能：点名的走 foot，已加载的正文在工具结果里，都不重复提示。"""
    if registry is None:
        return []
    excluded = set(explicit) | set(invoked)
    return sorted(
        name for name in set(active) - excluded if (skill := registry.get(name)) is not None and skill.enabled
    )


def history_path_skills(registry: SkillRegistry | None, tool_calls: Iterable[Mapping[str, Any]]) -> list[str]:
    """要发出的历史里各工具调用碰过的路径激活的技能；延迟调用按真实工具的入参算。"""
    if registry is None:
        return []
    paths = [path for call in tool_calls for path in file_paths_from_input(unwrap_deferred_call(call).get("args"))]
    return sorted(set(registry.check_conditional_paths(paths))) if paths else []


def history_skills(registry: SkillRegistry | None, history: Iterable[Any]) -> list[str]:
    """要发出的历史里路径激活的技能，并上摘要项记下的名单；已卸载的技能以注册表为准不再并回。"""
    if registry is None:
        return []
    calls = [
        {**call, "args": history_call_args(call)}
        for item in history
        for call in getattr(item, "tool_calls", None) or []
        if isinstance(call, dict)
    ]
    summarized = {name for item in history for name in getattr(item, "active_skills", None) or [] if name}
    kept = {name for name in summarized if isinstance(name, str) and registry.get(name) is not None}
    return sorted(set(history_path_skills(registry, calls)) | kept)


def skills_value(path_skills: Iterable[str], allowed_tools: Iterable[str]) -> str:
    lines: list[str] = []
    names = sorted(set(path_skills))
    if names:
        lines.append(PATH_SKILLS_INTRO)
        lines.extend(skill_load_line(name, json.dumps(name, ensure_ascii=False)) for name in names)
    tools = sorted({render_tool_allowlist_name(name) for name in allowed_tools})
    if tools:
        lines.append(f"{RECOMMENDED_TOOLS_SENTENCE.format(tools=', '.join(tools))} {OTHER_TOOLS_SENTENCE}")
    return "\n".join(lines)


def _skills(ctx: Mapping[str, Any]) -> str:
    path_skills = path_activated_skills(
        ctx.get("skill_registry"),
        ctx.get("active_skills") or (),
        explicit=ctx.get("explicit_skills") or (),
        invoked=ctx.get("invoked_skills") or (),
    )
    return skills_value(path_skills, ctx.get("skill_allowed_tools") or ())


SKILLS_PROVIDER = HeadProvider(key=HEAD_SKILLS, compute=_skills, events=frozenset({TURN_START, TOOL_PATHS}))

#: 轮内会变化、需要写 reminder 的提供者。
IN_TURN_PROVIDERS: tuple[HeadProvider, ...] = (SKILLS_PROVIDER,)

#: 工具执行后（不论读写了什么）：外部状态可能在本轮里变了，如设置页启停了 MCP 服务器。
#: 订阅它的提供者（`mcp_head.MCP_TOOL_RESULT_PROVIDER`）不放进 `IN_TURN_PROVIDERS`：
#: 压缩后的补发按 `TOOL_PATHS` 重算技能，MCP 的值已在 `HEAD_VALUES_STATE_KEY` 里。
TOOL_RESULT = "tool_result"
