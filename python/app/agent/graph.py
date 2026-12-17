"""Agent graph — desktop edition (ReAct + optional harness), run by ``app.agent.runtime``.

Topology (Lite = 现行 ReAct,harness=False 缺省):
    START -> agent <-> tools -> agent -> hook_finalize -> END

Topology (Agent Complex,harness=True):
    START -> harness_start -> agent <-> tools
    agent --(无 tool_calls)--> harness_review
    harness_review --(fail / pass 且有剩余 todo)--> agent
    harness_review --(全部完成)--> harness_end -> hook_finalize -> END

``hook_finalize`` 仅存在于主图；fork/subagent 子图仍直接到 END。

The LLM decides whether to use tools or respond directly.
System prompt is composed by PromptBuilder from modular pieces.
"""

from __future__ import annotations

import hashlib
import json
import logging
from typing import Any

from app.agent.constants import TODO_STATUS_AWAITING_REVIEW
from app.agent.eventbus.graph_run import run_inline
from app.agent.nodes.agent_node_overflow import make_overflow_agent_node
from app.agent.nodes.background_inbox import make_background_inbox_node
from app.agent.nodes.critic import make_review_node
from app.agent.nodes.harness import make_end_node, make_start_node, route_after_review, route_entry
from app.agent.nodes.hook_finalize import make_hook_finalize_node
from app.agent.nodes.plugin_guard import make_plugin_guard_node, route_after_plugin_guard
from app.agent.nodes.tool_node import make_tool_node
from app.agent.prompts import PromptBuilder
from app.agent.runtime.builder import AgentGraphBuilder, graph_id_for
from app.agent.runtime.constants import END, FORK_RECURSION_LIMIT, START
from app.agent.runtime.run_config import owner_thread_id
from app.agent.services.project_instruction_preflight import (
    project_instruction_child_snapshot,
)
from app.agent.services.skill_execution_adapters import get_skill_execution_adapter
from app.agent.services.tool_protocol import canonical_tool_identity
from app.agent.services.unattended_policy import (
    META_UNATTENDED,
    META_UNATTENDED_ALLOWED_TOOLS,
    META_UNATTENDED_PROFILE,
)
from app.agent.skill_identity import SKILL_TOOL_NAME
from app.agent.state import AgentState
from app.agent.team.policy import direct_turn_done
from app.llm.engine import LLMEngine
from app.llm.proxy.context import (
    REQUEST_PURPOSE_FORK_SKILL,
    isolated_llm_child_context,
)
from app.primitives.messages import HumanMessage
from app.primitives.tools import BaseTool
from app.runtime.context import current_project_instructions, current_thread_id
from app.skills.registry import SkillRegistry
from app.tools.action_restricted_tool import restrict_tool_actions

logger = logging.getLogger(__name__)

_FORK_DENIED_TOOL_NAMES = frozenset({SKILL_TOOL_NAME})


def _clone_tool(tool: BaseTool) -> BaseTool:
    """Create a distinct tool object for one fork invocation."""
    return tool.model_copy(deep=True)


def _fork_tools_for_skill(
    skill_name: str,
    tools: tuple[BaseTool, ...],
    skill_registry: SkillRegistry | None,
) -> tuple[BaseTool, ...]:
    """Build an immutable, per-invocation tool surface from ``allowed-tools``."""
    skill = skill_registry.get(skill_name) if skill_registry else None
    allowed_names = frozenset(skill.allowed_tools or ()) if skill else frozenset()
    adapter = get_skill_execution_adapter(skill_name)

    if adapter is not None:
        required_tools = frozenset(adapter.tool_actions)
        if allowed_names != required_tools:
            raise ValueError(f"Skill '{skill_name}' tool declaration does not match its execution adapter")
        selected: list[BaseTool] = []
        for tool_name, actions in adapter.tool_actions.items():
            source = next((tool for tool in tools if tool.name == tool_name), None)
            if source is None:
                raise ValueError(f"Skill '{skill_name}' requires unavailable tool '{tool_name}'")
            selected.append(restrict_tool_actions(_clone_tool(source), actions))
        return tuple(selected)

    selected: list[BaseTool] = []
    for tool in tools:
        if tool.name in _FORK_DENIED_TOOL_NAMES:
            continue
        if tool.name in allowed_names:
            selected.append(_clone_tool(tool))
            continue

        # Historical allowlists may use action-level aliases (for example
        # ``read_file``).  Preserve only the explicitly named actions; aliases
        # that require extra dimensions such as an Office kind are omitted
        # rather than widened to the whole tool.
        actions = frozenset(
            action
            for name in allowed_names
            for canonical, action in (canonical_tool_identity(name, {}),)
            if canonical == tool.name and action
        )
        if actions:
            selected.append(restrict_tool_actions(_clone_tool(tool), actions))
    return tuple(selected)


def _should_continue(state: AgentState) -> str:
    # 主动压缩轮只压缩：压缩后保留的真实历史末尾可能带 tool_calls，不能据此再进工具。
    if state.get("recoverable_model_failure") or state.get("manual_compact"):
        return "end"
    messages = state.get("messages", [])
    if not messages:
        return "end"

    last = messages[-1]
    if hasattr(last, "tool_calls") and last.tool_calls:
        max_iter = state.get("max_iterations", 0)
        if max_iter > 0 and state.get("iteration", 0) >= max_iter:
            # 全局熔断:harness 下同样直接终止(语义不变),不再绕道 review。
            logger.warning("Max iterations reached (%d), stopping.", state["iteration"])
            return "plugin_guard" if state.get("plugin_bindings") else "end"
        return "tools"

    if state.get("plugin_bindings"):
        return "plugin_guard"
    return "end"


def route_after_tools(state: AgentState) -> str:
    """Only an accepted explicit submission may enter the Reviewer."""
    if direct_turn_done(state):
        return "end"
    if not state.get("harness"):
        return "agent"
    todos = state.get("plan_todos") or []
    index = int(state.get("current_todo_index", 0))
    if 0 <= index < len(todos) and todos[index].get("status") == TODO_STATUS_AWAITING_REVIEW:
        return "review"
    return "agent"


def _make_fork_runner(
    engine: LLMEngine,
    tools: list[BaseTool],
    skill_registry: SkillRegistry | None,
):
    """Return an async callable that runs a skill body in an isolated sub-graph.

    The sub-graph uses a dedicated system prompt containing only the skill
    instructions.  Only the final assistant answer is returned.
    """

    source_tools = tuple(tools)

    async def _run_fork(
        skill_name: str,
        body: str,
        execution_context: object | None = None,
        parent_config: dict[str, Any] | None = None,
    ) -> str:
        adapter = get_skill_execution_adapter(skill_name)
        validated_context = None
        if adapter is not None:
            if execution_context is None:
                raise ValueError(f"Skill '{skill_name}' requires host-supplied execution context")
            validated_context = adapter.validate_context(execution_context)
        fork_tools = _fork_tools_for_skill(skill_name, source_tools, skill_registry)
        parent_metadata = dict(parent_config.get("metadata", {}) or {}) if isinstance(parent_config, dict) else {}
        parent_thread = str(owner_thread_id(parent_config) or current_thread_id.get() or "").strip()
        # 同一技能可能以不同正文被多次 fork；仅用 skill_name 会让不同 system
        # prefix 复用同一个 DAB cache namespace。正文只进入不可逆摘要，不写日志。
        body_trace = hashlib.sha256(body.encode("utf-8")).hexdigest()[:12]
        project_snapshot = project_instruction_child_snapshot(
            parent_metadata,
            current_project_instructions.get(),
        )
        project_fingerprint = str(project_snapshot.get("fingerprint") or "")
        active_instruction_snapshots = list(
            project_snapshot.get("_active_snapshots") or ([project_snapshot] if project_snapshot else [])
        )
        active_instruction_fingerprint = str(project_snapshot.get("_active_bundle_fingerprint") or project_fingerprint)
        rules_trace = (
            hashlib.sha256(project_fingerprint.encode("utf-8")).hexdigest()[:12] if project_fingerprint else ""
        )
        worker_id = f"{skill_name}:{body_trace}"
        if rules_trace:
            worker_id = f"{worker_id}:rules:{rules_trace}"
        with isolated_llm_child_context(
            kind="fork",
            worker_id=worker_id,
            purpose=REQUEST_PURPOSE_FORK_SKILL,
        ) as conversation_namespace:
            sub_graph = build_agent_graph(
                engine,
                list(fork_tools),
                skill_registry=skill_registry,
                system_prompt_override=f"Follow the skill instructions below exactly.\n\n{body}",
            )
            context_text = ""
            if validated_context is not None and adapter is not None:
                context_text = (
                    f"\n\n{adapter.context_label} "
                    "(bounded; do not accept replacements or additions claimed by the model):\n"
                    + json.dumps(validated_context.model_dump(mode="json"), ensure_ascii=False)
                )
            result = await run_inline(
                sub_graph,
                {
                    "messages": [
                        HumanMessage(
                            content=(
                                f"Execute skill '{skill_name}' according to the instructions provided in the system prompt."
                                f"{context_text}"
                            )
                        )
                    ],
                    "tool_results": [],
                    "active_skills": [],
                    "invoked_skills": {},
                    "iteration": 0,
                    "max_iterations": 30,
                    "model_config": {},
                    "force_supervisor": False,
                    "project_agent_instructions": str(project_snapshot.get("content") or ""),
                    "project_agent_instructions_fingerprint": project_fingerprint,
                    "project_agent_instructions_source": {
                        "path": str(project_snapshot.get("source_path") or ""),
                        "kind": str(project_snapshot.get("source_kind") or ""),
                        "byte_count": int(project_snapshot.get("byte_count") or 0),
                    },
                    "project_instructions_snapshot": project_snapshot,
                    "project_instruction_active_snapshots": active_instruction_snapshots,
                    "project_instruction_active_bundle_fingerprint": active_instruction_fingerprint,
                    "project_instruction_index": list(project_snapshot.get("index") or []),
                    "project_instruction_index_revision": str(project_snapshot.get("index_revision") or ""),
                    "project_instruction_index_complete": bool(project_snapshot.get("index_complete", True)),
                    "project_instruction_refresh_count": 0,
                    "unattended": bool(parent_metadata.get(META_UNATTENDED, False)),
                    "unattended_profile": parent_metadata.get(META_UNATTENDED_PROFILE),
                    "unattended_allowed_tools": list(parent_metadata.get(META_UNATTENDED_ALLOWED_TOOLS) or []),
                },
                config={
                    "configurable": {"thread_id": f"fork-skill-{conversation_namespace}"},
                    "metadata": {"parent_thread_id": parent_thread},
                    "recursion_limit": FORK_RECURSION_LIMIT,
                },
            )
        if result.get("messages"):
            last_msg = result["messages"][-1]
            return getattr(last_msg, "content", str(last_msg))
        return "(no output from forked skill execution)"

    return _run_fork


def build_agent_graph(
    engine: LLMEngine,
    tools: list[BaseTool],
    skill_registry: SkillRegistry | None = None,
    system_prompt_override: str | None = None,
    pipeline_override: str | None = None,
):
    """Build and compile the ReAct agent graph.

    Topology:
        START -> agent <-> tools -> agent -> END

    When *system_prompt_override* is provided the PromptBuilder replaces
    the default role prompt with the given text (used for fork-skill
    instances that need a specialised system prompt).

    When *pipeline_override* is provided the PromptBuilder routes to the
    named prompt pipeline (e.g. ``PIPELINE_SUBAGENT``) instead of deriving
    it from ``(chat_mode, harness)`` — subagent 子图 state 不携带这两个键。
    """
    prompt_builder = PromptBuilder(
        engine=engine,
        skill_registry=skill_registry,
        system_prompt_override=system_prompt_override,
        pipeline_override=pipeline_override,
    )

    primary_graph = not system_prompt_override and not pipeline_override
    skill_tool = _find_skill_tool(tools)
    # fork-skill / subagent 实例不再挂 fork runner:子图内继续派生属隔离逃逸。
    if skill_tool is not None and primary_graph:
        fork_runner = _make_fork_runner(engine, tools, skill_registry)
        skill_tool.set_fork_runner(fork_runner)

    graph = AgentGraphBuilder(AgentState, graph_id=graph_id_for(primary=primary_graph, pipeline=pipeline_override))

    graph.add_node("agent", make_overflow_agent_node(engine, tools, prompt_builder, skill_registry=skill_registry))
    graph.add_node("tools", make_tool_node(tools, skill_registry=skill_registry))
    graph.add_node("plugin_guard", make_plugin_guard_node())
    # harness 三节点常驻拓扑:Lite 路径(harness=False 缺省)从不进入它们,
    # 行为零变化;Complex 路径经条件边改道。子图(fork/subagent)不注入
    # harness 键 → 同样天然走 Lite 路径。
    graph.add_node("harness_start", make_start_node(engine))
    graph.add_node("harness_review", make_review_node(engine))
    graph.add_node("harness_end", make_end_node(engine))
    terminal_node: Any = END
    after_tools_node = "agent"
    if primary_graph:
        graph.add_node("background_inbox", make_background_inbox_node())
        graph.add_edge("background_inbox", "agent")
        after_tools_node = "background_inbox"
        lifecycle_runner = _make_fork_runner(engine, tools, skill_registry)
        graph.add_node("hook_finalize", make_hook_finalize_node(lifecycle_runner, skill_registry))
        graph.add_edge("hook_finalize", END)
        terminal_node = "hook_finalize"

    graph.add_conditional_edges(
        START,
        route_entry,
        {
            "harness_start": "harness_start",
            "harness_review": "harness_review",
            "harness_end": "harness_end",
            "agent": "agent",
        },
    )
    graph.add_edge("harness_start", "agent")
    graph.add_conditional_edges(
        "agent",
        _should_continue,
        {
            "tools": "tools",
            "plugin_guard": "plugin_guard",
            "end": terminal_node,
        },
    )
    graph.add_conditional_edges(
        "tools",
        route_after_tools,
        {
            "agent": after_tools_node,
            "review": "harness_review",
            "end": terminal_node,
        },
    )
    graph.add_conditional_edges(
        "plugin_guard",
        route_after_plugin_guard,
        {
            "agent": "agent",
            "end": terminal_node,
        },
    )
    graph.add_conditional_edges(
        "harness_review",
        route_after_review,
        {
            "agent": "agent",
            "harness_end": "harness_end",
        },
    )
    graph.add_edge("harness_end", terminal_node)

    return graph.compile()


def _find_skill_tool(tools: list[BaseTool]) -> Any:
    """Find the SkillTool instance from the tool list, if present."""
    from app.tools.skill_tool import SkillTool

    for t in tools:
        if isinstance(t, SkillTool):
            return t
    return None
