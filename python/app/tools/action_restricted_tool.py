"""为混合读写领域工具生成只暴露指定 action 的运行时变体。"""

from __future__ import annotations

import copy
from typing import Any

from app.agent.nodes.tool_bus import invoke_tool_on_bus
from app.primitives.config import RunnableConfig
from app.primitives.function_calling import convert_to_tool_schema
from app.primitives.tools import BaseTool, StructuredTool


def _branch_action(branch: dict[str, Any]) -> str:
    action = (branch.get("properties") or {}).get("action") or {}
    return str(action.get("const") or "")


def _restricted_parameters(tool: BaseTool, allowed_actions: frozenset[str]) -> dict[str, Any]:
    parameters = copy.deepcopy(convert_to_tool_schema(tool)["function"]["parameters"])
    union_key = "oneOf" if "oneOf" in parameters else "anyOf"
    branches = parameters.get(union_key)
    if not isinstance(branches, list):
        raise ValueError(f"{tool.name} 没有顶层 action 判别联合")
    kept = [branch for branch in branches if isinstance(branch, dict) and _branch_action(branch) in allowed_actions]
    if not kept:
        raise ValueError(f"{tool.name} 没有可用 action: {sorted(allowed_actions)}")
    parameters[union_key] = kept
    discriminator = parameters.get("discriminator")
    if isinstance(discriminator, dict) and isinstance(discriminator.get("mapping"), dict):
        discriminator["mapping"] = {
            action: ref for action, ref in discriminator["mapping"].items() if action in allowed_actions
        }
    return parameters


def restrict_tool_actions(tool: BaseTool, allowed_actions: frozenset[str]) -> BaseTool:
    """返回同名工具变体，wire 只含允许分支，执行时也做 action 守门。"""
    parameters = _restricted_parameters(tool, allowed_actions)

    async def _dispatch(config: RunnableConfig, **kwargs: Any) -> Any:
        action = str(kwargs.get("action") or "")
        if action not in allowed_actions:
            return f"Error: {tool.name} action {action!r} 不在当前工具权限范围内"
        return await invoke_tool_on_bus(tool, kwargs, config)

    return StructuredTool.from_function(
        coroutine=_dispatch,
        name=tool.name,
        description=tool.description,
        args_schema=parameters,
    )
