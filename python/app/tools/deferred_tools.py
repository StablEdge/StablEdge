"""延迟工具的两个元工具：``tool_search`` 与 ``call_deferred_tool``。

延迟工具不进 bind 的工具列表，工具列表与 system 在一个上下文周期内保持字节稳定；
模型先用 ``tool_search`` 取完整定义，再经 ``call_deferred_tool`` 调用。
``call_deferred_tool`` 在 ``tool_node`` 入口就被解包成真实调用，正常情况下它本身不会执行。
"""

from __future__ import annotations

import json
import re
from typing import Any

from pydantic import BaseModel, Field

from app.primitives.config import RunnableConfig
from app.primitives.function_calling import convert_to_tool_schema
from app.primitives.tools import BaseTool, StructuredTool
from app.tools.deferred_tool_constants import (
    CALL_DEFERRED_TOOL_NAME,
    DEFERRED_META_TOOL_NAMES,
    TOOL_SEARCH_TOOL_NAME,
)

MAX_SEARCH_RESULTS = 5
_SELECT_PREFIX = "select:"
_TERM_SPLIT = re.compile(r"[\s,，、]+")

TOOL_SEARCH_DESCRIPTION = (
    "Get the full definition of deferred tools (name, purpose, parameter JSON Schema). Deferred tools are not in the tool list; "
    "get the definition with this tool before calling one. Write query as `select:name1,name2` to fetch by exact name, "
    "or as keywords to search names and descriptions (at most 5 results). "
    "It also finds the user's registered local CLIs (`select:cli:<name>` fetches one by name)."
)
CALL_DEFERRED_TOOL_DESCRIPTION = (
    "Call a deferred tool. name is the tool name; arguments is the parameter object filled in per the schema returned by tool_search. "
    "It works the same as calling the tool directly; approval and permission rules still apply."
)


class ToolSearchInput(BaseModel):
    query: str = Field(description="`select:name1,name2` for exact names, or keywords to search")


class CallDeferredToolInput(BaseModel):
    name: str = Field(description="Name of the deferred tool")
    arguments: dict[str, Any] = Field(default_factory=dict, description="Parameter object for the tool")


def _visible_tools(catalog: list[BaseTool], metadata: dict[str, Any]) -> list[BaseTool]:
    """与 agent 节点 bind 前同一套过滤：团队、待确定表适用范围、模式、图片能力、宿主能力（实时值）。"""
    from app.agent.services.host_capability_policy import HOST_CAPABILITIES_KEY, apply_host_capabilities
    from app.agent.services.mode_policy import filter_tools_by_mode, filter_tools_by_vision
    from app.agent.team.policy import filter_team_tools
    from app.tools.question_scope import filter_question_tools

    tools = filter_tools_by_mode(
        filter_question_tools(filter_team_tools(catalog, metadata), metadata),
        metadata.get("chat_mode"),
        harness=bool(metadata.get("harness")),
        task_builder=bool(metadata.get("task_builder")),
        task_builder_multi_task=bool(metadata.get("task_builder_multi_task")),
        plugin_studio_enabled=bool(metadata.get("plugin_studio_enabled")),
    )
    if "model_supports_vision" in metadata:
        tools = filter_tools_by_vision(tools, supports_multimodal=bool(metadata["model_supports_vision"]))
    return apply_host_capabilities(tools, metadata.get(HOST_CAPABILITIES_KEY))


def _definition(tool: BaseTool) -> dict[str, Any]:
    function = convert_to_tool_schema(tool)["function"]
    return {
        "name": function["name"],
        "description": function.get("description", ""),
        "parameters": function.get("parameters", {}),
    }


def search_tools(catalog: list[BaseTool], query: str) -> list[BaseTool]:
    """``select:`` 前缀按名字精确取；否则按命中的关键词个数排序（名字命中权重更高）。"""
    text = query.strip()
    if text.lower().startswith(_SELECT_PREFIX):
        wanted = [term for term in _TERM_SPLIT.split(text[len(_SELECT_PREFIX) :]) if term]
        by_name = {tool.name: tool for tool in catalog}
        return [by_name[name] for name in dict.fromkeys(wanted) if name in by_name]
    terms = [term.lower() for term in _TERM_SPLIT.split(text) if term]
    if not terms:
        return []
    exact = [tool for tool in catalog if tool.name.lower() in terms]
    if exact:
        return exact[:MAX_SEARCH_RESULTS]
    scored: list[tuple[int, str, BaseTool]] = []
    for tool in catalog:
        name, description = tool.name.lower(), (tool.description or "").lower()
        score = sum(3 if term in name else 1 for term in terms if term in name or term in description)
        if score:
            scored.append((-score, tool.name, tool))
    return [tool for _, _, tool in sorted(scored, key=lambda item: item[:2])[:MAX_SEARCH_RESULTS]]


def make_deferred_meta_tools(tools: list[BaseTool]) -> list[BaseTool]:
    """以全部已注册工具为检索目录构造两个元工具；可见范围按当轮模式再过滤一次。"""
    catalog = [tool for tool in tools if tool.name not in DEFERRED_META_TOOL_NAMES]

    async def tool_search(query: str, config: RunnableConfig = None) -> str:  # type: ignore[assignment]
        from app.agent.services.cli_adapter import cli_search_entries
        from app.agent.services.mcp_search import is_server_query, mcp_search_entries, with_builtin_kind
        from app.issues_gate.tool_filter import filter_gated_tools

        metadata = dict((config or {}).get("metadata") or {})
        # 受任务约束的会话搜不到间接执行工具、外部任务会话搜不到整工具受封顶的工具（宿主 issues gate 一次批量判定）。
        server_query = is_server_query(query, metadata)
        visible = [] if server_query else await filter_gated_tools(_visible_tools(catalog, metadata))
        found = search_tools(visible, query)
        builtin = [_definition(tool) for tool in found]
        mcp = await mcp_search_entries(query, metadata)
        # CLI 条目追加在最后；没有命中时为空，输出与接入前逐字一致。
        extra = mcp + ([] if server_query else await cli_search_entries(query, metadata))
        if not builtin and not extra:
            return f"没有找到与 {query!r} 匹配的工具。"
        return json.dumps(with_builtin_kind(builtin, extra) + extra, ensure_ascii=False)

    async def call_deferred_tool(name: str = "", arguments: Any = None) -> str:
        return (
            "Error: call_deferred_tool 需要 name（工具名）和 arguments（参数对象）；"
            "先用 tool_search 取到该工具的定义，再按定义填写 arguments。"
        )

    return [
        StructuredTool.from_function(
            coroutine=tool_search,
            name=TOOL_SEARCH_TOOL_NAME,
            description=TOOL_SEARCH_DESCRIPTION,
            args_schema=ToolSearchInput,
        ),
        StructuredTool.from_function(
            coroutine=call_deferred_tool,
            name=CALL_DEFERRED_TOOL_NAME,
            description=CALL_DEFERRED_TOOL_DESCRIPTION,
            args_schema=CallDeferredToolInput,
        ),
    ]
