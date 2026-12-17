"""agent 节点的请求组装：绑定工具与模型参数、拼 system 与历史、算 cache 快照。"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from app.agent.context.cache_boundary import (
    build_cache_snapshot,
    instruction_snapshot_fingerprint,
)
from app.agent.context.cache_metadata import fingerprint, sort_tools
from app.agent.context.context_cycle import ContextCycle, cycle_mode_profile, frozen_mode_state
from app.agent.context.skill_context_metrics import compute_skill_context_metrics
from app.agent.nodes.agent_subagent_catalog import insert_available_subagents_message
from app.agent.nodes.plugin_guard import PLUGIN_WORKSPACE_TOOL_NAME, plugin_requirement
from app.agent.nodes.prepared_request import PreparedRequest
from app.agent.nodes.tool_support import model_accepts_tools
from app.agent.prompts import PromptBuilder
from app.agent.prompts.cicd_prompt import resident_tools
from app.agent.services.host_capability_policy import HOST_CAPABILITIES_KEY, apply_host_capabilities
from app.agent.services.mode_policy import (
    bind_with_deferred,
    deferred_tool_names,
    filter_tools_by_mode,
    filter_tools_by_vision,
)
from app.agent.slot_effort import state_thinking_params
from app.agent.state import AgentState
from app.agent.team.policy import filter_team_tools
from app.agent.team.prompts import direct_turn_message
from app.issues_gate.tool_filter import filter_gated_tools
from app.llm.engine import LLMEngine
from app.llm.model_catalog import thinking_caps_of
from app.llm.proxy.constants import PARAM_THINKING
from app.primitives.config import RunnableConfig
from app.primitives.messages import SystemMessage
from app.task_builder.constants import is_multi_task_builder
from app.tools.question_scope import filter_question_tools

# 周期管线的作用域随用户消息 head 发送，缓存快照里记一个固定值；Host 要求它是合法 SHA-256 摘要，不能留空。
CYCLE_SCOPE_FINGERPRINT = fingerprint({"scope": "definition-head"})


def _surface_mode_signature(state: AgentState) -> str:
    """周期内缓存快照记周期起点的模式签名：切换模式不改 system 与工具，不另算边界。"""
    profile = cycle_mode_profile(ContextCycle.from_payload(state.get("context_cycle")))
    return str((profile or {}).get("mode_signature") or state.get("mode_signature") or "")


async def _prepare_agent_request(
    engine: LLMEngine,
    base_tools: list,
    prompt_builder: PromptBuilder,
    state: AgentState,
    current_messages: list,
    model_id: str,
    config: RunnableConfig | None,
    catalog_loader: Callable[[AgentState, RunnableConfig | None], Awaitable[SystemMessage | None]],
    capture: dict[str, Any] | None = None,
) -> PreparedRequest:
    """Build the bound model, wire messages, and cache snapshot for one call.

    *capture* 收到快照参数与 ``forced_tool_choice``，供上下文 Fork 冻结本次请求。
    """
    llm = await engine.get_model(model_id)
    forced_tool_choice = False
    # 待确定表工具只给本轮适用的主 Agent；子代理子图也走这里，由 config 里的子代理身份排除。
    enriched_tools = filter_question_tools(filter_team_tools(list(base_tools), state), state, config)
    # 受任务约束的会话不暴露间接执行工具、外部任务会话（Q315）不暴露整工具受封顶的工具（浏览器、联网读取、
    # MCP 等）：由宿主 issues gate 判定，两道合成一次批量询问（Q-49），问不到同样不暴露。
    enriched_tools = await filter_gated_tools(enriched_tools)
    cycle_enabled = getattr(prompt_builder, "cycle_enabled", None)
    in_cycle = bool(callable(cycle_enabled) and cycle_enabled(state))
    # 周期内 system 与工具列表按周期起点的模式生成，切换模式写在 head 的 mode 键；执行层守门仍看当前模式。
    surface_state = frozen_mode_state(state) if in_cycle else state
    # 宿主做不到的工具与浏览器动作在 bind 时就隐藏；周期内按周期起点的能力。子代理 state 没有它，退回父图下发的 metadata。
    host_capabilities = surface_state.get(
        HOST_CAPABILITIES_KEY, ((config or {}).get("metadata") or {}).get(HOST_CAPABILITIES_KEY)
    )
    visible_tools = filter_tools_by_vision(
        filter_tools_by_mode(
            enriched_tools,
            surface_state.get("chat_mode"),
            harness=bool(state.get("harness")),
            task_builder=bool(state.get("task_builder")),
            task_builder_multi_task=is_multi_task_builder(state.get("task_builder_context")),
            plugin_studio_enabled=bool(surface_state.get("plugin_studio_enabled")),
        ),
        # 多模态模型：view_image 替代 analyze_image(s)；非多模态：反之。
        supports_multimodal=bool(state.get("model_supports_vision")),
    )
    visible_tools = apply_host_capabilities(visible_tools, host_capabilities)
    # P-038：模型声明不支持工具时整轮按纯对话发：不绑工具（连空列表也不发），system 也不列工具。
    accepts_tools = await model_accepts_tools(engine, model_id)
    if not accepts_tools:
        visible_tools = []
    # system 按本轮可用的全部工具写（延迟工具在静态段列名字），bind 的列表去掉延迟工具。
    prompt_tools = sort_tools(visible_tools)
    mode_tools = sort_tools(
        bind_with_deferred(
            visible_tools,
            enriched_tools,
            deferred_tool_names(visible_tools, resident=resident_tools(bool(state.get("cicd_conversation")))),
        )
        if in_cycle and accepts_tools
        else visible_tools
    )
    llm_with_tools = llm.bind_tools(mode_tools) if accepts_tools else llm
    if plugin_requirement(state) is not None and any(tool.name == PLUGIN_WORKSPACE_TOOL_NAME for tool in mode_tools):
        llm_with_tools = llm_with_tools.bind(
            tool_choice={"type": "function", "function": {"name": PLUGIN_WORKSPACE_TOOL_NAME}}
        )
        forced_tool_choice = True

    thinking = state_thinking_params(state, caps=thinking_caps_of(model_id))
    if thinking:
        llm_with_tools = llm_with_tools.bind(**thinking)
        cache_request_options = dict(thinking)
    else:
        cache_request_options = {PARAM_THINKING: "provider_default"}

    build_with_metadata = getattr(prompt_builder, "build_with_metadata", None)
    if callable(build_with_metadata):
        prompt_result = await build_with_metadata(surface_state, prompt_tools, model_key=model_id)
        system_content = prompt_result.content
        skill_system_chars = prompt_result.skill_system_chars
        system_skill_names = prompt_result.system_skill_names
    else:
        system_content = await prompt_builder.build(surface_state, prompt_tools, model_key=model_id)
        skill_system_chars = 0
        system_skill_names = frozenset()

    # 周期管线的子代理目录在 system 快照段里，变化随用户消息 head 发送。
    # 办公室对话不插子代理目录；用户 @ 成员的那一轮改插转交提示，位置相同。
    catalog_message = None if in_cycle else (await catalog_loader(state, config) or direct_turn_message(state))
    wire_history = insert_available_subagents_message(current_messages, catalog_message)
    llm_messages = [SystemMessage(content=system_content), *wire_history]
    metrics = compute_skill_context_metrics(
        wire_history,
        skill_system_chars=skill_system_chars,
        system_skill_names=system_skill_names,
    )
    # 周期管线里项目指令、记忆只在快照段，作用域在 head：周期内它们变了 system 不变，
    # 不另算边界；快照段本身的变化由 system 指纹体现。
    instruction_fingerprint = (
        instruction_snapshot_fingerprint()
        if in_cycle
        else instruction_snapshot_fingerprint(
            project_instructions_fingerprint=str(state.get("project_agent_instructions_fingerprint") or ""),
            global_memory=str(state.get("long_term_memory") or ""),
        )
    )
    snapshot_inputs = dict(
        system_content=system_content,
        tools=mode_tools,
        model_key=model_id,
        request_options=cache_request_options,
        scope_fingerprint=CYCLE_SCOPE_FINGERPRINT if in_cycle else state.get("scope_fingerprint", ""),
        instruction_fingerprint=instruction_fingerprint,
        mode_signature=_surface_mode_signature(state) if in_cycle else str(state.get("mode_signature") or ""),
        model_config_fingerprint=str(state.get("model_config_fingerprint") or ""),
        structure_extras={
            "skills": state.get("invoked_skills", {}),
            "skill_allowed_tools": sorted(set(state.get("skill_allowed_tools", []))),
            "available_subagents": str(catalog_message.content) if catalog_message is not None else "",
        },
        skill_system_chars=metrics.skill_system_chars,
        skill_tool_message_chars=metrics.skill_tool_message_chars,
        duplicate_skill_count=metrics.duplicate_skill_count,
    )
    snapshot = build_cache_snapshot(messages=wire_history, **snapshot_inputs)
    if capture is not None:
        capture.update(
            snapshot_inputs=snapshot_inputs,
            forced_tool_choice=forced_tool_choice,
            catalog_message=catalog_message,
        )
    return PreparedRequest(llm_with_tools, enriched_tools, wire_history, llm_messages, system_content, snapshot)
