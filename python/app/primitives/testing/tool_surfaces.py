"""生产工具面：主 Agent 全量、各子代理预设、MCP 临时工具（装配顺序照 ``app/api/agent/deps.py``）。

比对（``app/primitives/test_native_goldens_tools.py``）用这一份，与当初录制时装配的是同一批工具。依赖在函数里导入：只在真正装配时才拉起整个 Agent 栈。
"""

from __future__ import annotations

from typing import Any

MCP_GOLDEN_NAME = "mcp__golden__echo"
MAIN_SURFACE = "main"
SAME_AS_MAIN = "same_as_main"


def build_surfaces() -> dict[str, list[Any]]:
    from app.agent.services.mcp_adapter import McpTool
    from app.agent.subagents import create_default_registry
    from app.agent.team.task_tool import create_team_tools
    from app.api.agent import deps
    from app.skills.registry import get_shared_registry
    from app.tools.deferred_tools import make_deferred_meta_tools
    from app.tools.delegate import create_subagent_tool
    from app.tools.schedule_tool import registered_schedule_tools
    from app.tools.skill_tool import create_skill_tool

    engine = deps._get_engine()
    base = deps._get_base_tools()
    skill_registry = get_shared_registry()
    research, operator_tools = deps._get_research_tools(base), deps._get_operator_tools(base)
    registry = create_default_registry(research, operator_tools)
    subagent_tool = create_subagent_tool(engine, registry, base, skill_registry)
    skill_tool = create_skill_tool(skill_registry)
    team_tools = create_team_tools(engine, base + [skill_tool], skill_registry)
    main = base + [subagent_tool, skill_tool, *team_tools, *registered_schedule_tools()]
    main += make_deferred_meta_tools(main)
    surfaces: dict[str, list[Any]] = {MAIN_SURFACE: main}
    for spec in registry.list_all():
        surfaces[f"subagent:{spec.name}"] = list(spec.tools or [])
    surfaces["dynamic"] = [McpTool(name=MCP_GOLDEN_NAME)]
    return surfaces


def dedupe_records(surfaces: dict[str, list[dict[str, Any]]]) -> dict[str, list[dict[str, Any]]]:
    """子代理工具面里和主工具面完全相同的工具只记名字（文件从近 1 MB 降下来）。"""
    main = {record["name"]: record for record in surfaces[MAIN_SURFACE]}
    out: dict[str, list[dict[str, Any]]] = {}
    for surface, records in surfaces.items():
        if surface == MAIN_SURFACE:
            out[surface] = records
            continue
        out[surface] = [{"name": r["name"], SAME_AS_MAIN: True} if main.get(r["name"]) == r else r for r in records]
    return out


def expand_records(surfaces: dict[str, list[dict[str, Any]]]) -> dict[str, list[dict[str, Any]]]:
    """``dedupe_records`` 的逆操作：只记了名字的条目换回主工具面的完整记录。"""
    main = {record["name"]: record for record in surfaces[MAIN_SURFACE]}
    return {
        surface: [main[r["name"]] if r.get(SAME_AS_MAIN) else r for r in records]
        for surface, records in surfaces.items()
    }
