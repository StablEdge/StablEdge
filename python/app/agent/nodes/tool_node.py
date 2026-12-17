"""Tool-execution node: concurrent reads and serialized writes."""

from __future__ import annotations

import asyncio
from typing import Any

from app.agent.constants import HARNESS_STATE_SCHEMA_VERSION, TOOL_RESULT_INVOKED_KEY
from app.agent.context.tool_budget import enforce_tool_result_budget, model_visible_overrides
from app.agent.context_fork import CONTEXT_FORK_METADATA_KEY, gate_context_fork_calls
from app.agent.eventbus.constants import META_SUBAGENT_CAPABILITY
from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.names import (
    CUSTOM_EVENT_EXECUTOR_TODO_UPDATE,
    CUSTOM_EVENT_SKILL_RUNTIME_STATE,
    CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT,
)
from app.agent.nodes.definition_reminder import announce_image_injection, escape_tool_messages, finish_definition_frames
from app.agent.nodes.harness import persist_harness_update
from app.agent.nodes.tool_execution import (
    MAX_PARALLEL_TOOL_CALLS,
    _run_one,  # noqa: F401 - compatibility import
    execute_partitioned,
    gate_tool_calls,
    partition_tool_calls,
)
from app.agent.nodes.tool_harness_results import _apply_harness_results
from app.agent.services.empty_args_guard import escalate_empty_args
from app.agent.services.focus_risk import FOCUS_MODE_METADATA_KEY, FOCUS_REMOTE_METADATA_KEY
from app.agent.services.host_capability_policy import HOST_CAPABILITIES_KEY
from app.agent.services.image_injection import tool_image_injection
from app.agent.services.project_instruction_preflight import (
    PROJECT_INSTRUCTIONS_RUNTIME_METADATA_KEY,
    preflight_project_instructions,
    project_instruction_runtime_metadata,
    refresh_project_instructions_after_proposal,
    update_project_instruction_shell_scopes,
)
from app.agent.services.repeat_failure_guard import turn_tool_results
from app.agent.services.safety_confirmation import (
    SAFETY_OVERRIDE_METADATA_KEY,
    resolve_safety_confirmation,
    thread_safety_override,
)
from app.agent.services.skill_execution_adapters import (
    SKILL_EXECUTION_CONTEXT_METADATA_KEY,
    get_skill_execution_adapter,
)
from app.agent.services.skill_policy import (
    activate_skills_for_paths,
    extract_invoked_skills,
    resolve_tool_restrictions,
)
from app.agent.services.skill_runtime import skill_runtime_payload
from app.agent.services.subagent_build_guard import gate_subagent_build_calls
from app.agent.services.tool_call_utils import (
    extract_file_paths_from_results,
    normalize_tool_calls,
)
from app.agent.services.unattended_policy import (
    META_HOST_BACKGROUND_WAKE,
    META_UNATTENDED,
    META_UNATTENDED_ALLOWED_TOOLS,
    META_UNATTENDED_PROFILE,
)
from app.agent.services.wire_calls import normalize_call_for_execution
from app.agent.skill_identity import is_skill_load, verbatim_call_ids
from app.agent.slot_effort import state_thinking_metadata
from app.agent.state import AgentState
from app.agent.subagent_runtime.inbox import append_steer_messages
from app.agent.team.policy import team_runtime_metadata
from app.primitives.config import RunnableConfig
from app.primitives.messages import BaseMessage, ToolMessage
from app.primitives.tools import BaseTool
from app.runtime.context import current_messages
from app.skills.registry import SkillRegistry
from app.task_builder.constants import is_multi_task_builder
from app.tools.delegate_constants import SUBAGENT_MAX_PARALLEL_CALLS
from app.tools.question_constants import QUESTION_ELIGIBLE_KEY

MAX_SUBAGENT_CALLS_PER_TURN = SUBAGENT_MAX_PARALLEL_CALLS


async def _announce_unexecuted_results(
    executed: list[tuple[ToolMessage, dict[str, Any]]],
    messages: list[BaseMessage],
    config: RunnableConfig,
) -> None:
    """被拦下的调用没有 ``tool_end``；按写进历史的 ToolMessage 原文补发结果事件。"""
    names = {
        str(result.get("tool_call_id") or ""): str(result.get("tool_name") or "")
        for _, result in executed
        if not result.get(TOOL_RESULT_INVOKED_KEY)
    }
    for message in messages:
        call_id = getattr(message, "tool_call_id", "")
        if not isinstance(message, ToolMessage) or not call_id or call_id not in names:
            continue
        await dispatch(
            CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT,
            {"tool": names[call_id], "call_id": call_id, "output": str(message.content)},
        )


# Public factory


def make_tool_node(
    tools: list[BaseTool],
    skill_registry: SkillRegistry | None = None,
):
    """Create the LangGraph tool-execution node function."""
    tool_map = {tool.name: tool for tool in tools}

    async def tool_node(state: AgentState, config: RunnableConfig) -> dict[str, Any]:
        messages = state.get("messages", [])
        if not messages:
            return {}

        last_message = messages[-1]
        # 延迟调用在这里就换成真实工具、包进 input 的参数在这里展开：之后的守门、审批、事件和结果
        # 都只认真实工具名与平铺参数。call_deferred_tool 本身和它的目标都可能被包一层，两处各展开一次。
        # 模型原样发出的调用挂在改写后的调用上，tool_start 帧据此带 wire_name / wire_args（见 wire_calls）。
        tool_calls = [
            normalize_call_for_execution(call, tool_map)
            for call in normalize_tool_calls(getattr(last_message, "tool_calls", None) or [])
        ]
        if not tool_calls:
            return {}

        allowed_calls, rejected = gate_tool_calls(
            tool_calls, previous_results=turn_tool_results(state), source_message=last_message
        )
        run_metadata = config.get("metadata") or {}
        if run_metadata.get(CONTEXT_FORK_METADATA_KEY):
            capability = str(run_metadata.get(META_SUBAGENT_CAPABILITY) or "")
            allowed_calls, fork_denied = gate_context_fork_calls(allowed_calls, capability)
            rejected = [*rejected, *fork_denied]
        # 可写子代理不许跑构建：由主 Agent 合并后统一构建（2026-10-26 多个子代理同时构建写满硬盘）。
        allowed_calls, build_denied = gate_subagent_build_calls(
            allowed_calls, str(run_metadata.get(META_SUBAGENT_CAPABILITY) or "")
        )
        rejected = [*rejected, *build_denied]
        instruction_preflight = await preflight_project_instructions(allowed_calls, state, config)
        if instruction_preflight.rejected:
            # 规则刷新只拦受影响作用域上的写，目标解析失败只拦自身；其余调用照常执行。
            rejected_ids = {str(result.get("tool_call_id") or "") for _, result in instruction_preflight.rejected}
            allowed_calls = [call for call in allowed_calls if str(call.get("id") or "") not in rejected_ids]

        enriched_meta = dict(config.get("metadata", {}) or {})
        safety_override = thread_safety_override(state, enriched_meta)
        enriched_meta.update(
            {
                "model_config": state.get("model_config", {}),
                "active_skills": state.get("active_skills", []),
                "max_iterations": state.get("max_iterations", 0),
                # 本轮思考开关与档位：委托子代理按它继承（tools.delegate_thinking）。
                **state_thinking_metadata(state),
                "skill_allowed_tools": state.get("skill_allowed_tools", []),
                # Agent 执行安全确认总开关：默认开启；关闭后安全确认卡不再弹出。对话窗口可单独覆盖（只作用于该对话的请求，不改全局）。
                "agent_safety_confirmation_enabled": resolve_safety_confirmation(safety_override),
                SAFETY_OVERRIDE_METADATA_KEY: safety_override,
                # 会话模式：chat 时 _run_one 守门拒绝白名单外工具（纵深防御）。
                "chat_mode": state.get("chat_mode", ""),
                "harness": state.get("harness", False),
                # Task Builder 请求级专属工具面；普通模式反向禁止图工具。
                "task_builder": state.get("task_builder", False),
                "task_builder_multi_task": is_multi_task_builder(state.get("task_builder_context")),
                "plugin_studio_enabled": state.get("plugin_studio_enabled", False),
                # 待确定表适用：question_* 执行守门与 tool_search 都看它；子代理 state 没有它，这里写成 False。
                QUESTION_ELIGIBLE_KEY: bool(state.get(QUESTION_ELIGIBLE_KEY)),
                # tool_search 按图片能力、宿主实时能力与模式过滤可见工具，和 bind 时一致；执行守门也看宿主能力，子代理 state 没有它时沿用父图 metadata。
                "model_supports_vision": bool(state.get("model_supports_vision")),
                HOST_CAPABILITIES_KEY: state.get(HOST_CAPABILITIES_KEY, enriched_meta.get(HOST_CAPABILITIES_KEY)),
                # 专注对话：高危终端命令逐次确认（focus_risk）。
                FOCUS_MODE_METADATA_KEY: state.get("focus_system_prompt") is not None,
                FOCUS_REMOTE_METADATA_KEY: bool(state.get("focus_remote")),
                # 办公室对话的团队快照；成员子图的 state 没有它，这里显式写 None 盖掉父图继承的值。
                "team": team_runtime_metadata(state),
                "team_thread_id": state.get("team_thread_id"),
                # 只有任务画布显式下发档位；缺省 None = 未设置，走通用安全确认（对话页任务档）。
                "task_builder_shell_policy": state.get("task_builder_shell_policy"),
                # 无人值守（任务中心 agent 节点，§9.2）：_run_one 守门 + 审批入口自动裁决共用这三个键。
                META_UNATTENDED: state.get("unattended", False),
                META_UNATTENDED_PROFILE: state.get("unattended_profile"),
                META_UNATTENDED_ALLOWED_TOOLS: state.get("unattended_allowed_tools", []),
                META_HOST_BACKGROUND_WAKE: state.get("host_background_wake", False),
                PROJECT_INSTRUCTIONS_RUNTIME_METADATA_KEY: project_instruction_runtime_metadata(
                    {**state, **instruction_preflight.state_update}  # type: ignore[typeddict-item]
                ),
            }
        )
        execution_contexts: dict[str, dict[str, Any]] = {}
        for call in allowed_calls:
            if not is_skill_load(call.get("name"), args := call.get("args")) or not isinstance(args, dict):
                continue
            skill_name = str(args.get("skill_name") or "")
            adapter = get_skill_execution_adapter(skill_name)
            if adapter is None:
                continue
            context = adapter.build_context(
                messages,
                state.get("tool_results", []),
            )
            if context is not None:
                execution_contexts[skill_name] = context
        if execution_contexts:
            enriched_meta[SKILL_EXECUTION_CONTEXT_METADATA_KEY] = execution_contexts
        enriched_config: RunnableConfig = {**config, "metadata": enriched_meta}

        semaphore = asyncio.Semaphore(MAX_PARALLEL_TOOL_CALLS)
        groups = partition_tool_calls(allowed_calls)
        messages_token = current_messages.set(messages)
        try:
            executed = await execute_partitioned(groups, tool_map, semaphore, enriched_config)
        finally:
            current_messages.reset(messages_token)
        # 按模型发出的调用顺序排列：部分调用被拦下时，运行态与前端按 tool_calls 重建的历史一致。
        call_order = {str(call.get("id") or ""): index for index, call in enumerate(tool_calls)}
        executed = sorted(
            executed + instruction_preflight.rejected + rejected,
            key=lambda item: call_order.get(str(item[0].tool_call_id or ""), len(call_order)),
        )
        # 同一工具连续空参数：第 2 次起要求停用该工具；满上限由 agent 节点停止本轮。
        executed = escalate_empty_args(executed, turn_tool_results(state))
        shell_scope_update = update_project_instruction_shell_scopes(state, executed)
        proposal_scope_update = await refresh_project_instructions_after_proposal(
            state,
            executed,
            enriched_config,
        )
        executed, harness_update = await _apply_harness_results(state, executed, enriched_config)
        skip_replay_append = bool(harness_update.pop("_skip_tool_result_append", False))
        if state.get("harness") and harness_update and not skip_replay_append:
            revision = await persist_harness_update(
                state,
                harness_update,
                enriched_config,
            )
            if revision is not None:
                harness_update["harness_revision"] = revision
                if "execution_todos" in harness_update:
                    plan_todos = state.get("plan_todos") or []
                    todo_index = int(state.get("current_todo_index", 0))
                    parent_todo_id = (
                        str(plan_todos[todo_index].get("id") or "") if 0 <= todo_index < len(plan_todos) else ""
                    )
                    await dispatch(
                        CUSTOM_EVENT_EXECUTOR_TODO_UPDATE,
                        {
                            "schema_version": HARNESS_STATE_SCHEMA_VERSION,
                            "plan_id": state.get("plan_id", ""),
                            "parent_todo_id": parent_todo_id,
                            "todos": harness_update["execution_todos"].get(parent_todo_id, []),
                        },
                    )

        raw_messages = [tm for tm, _ in executed]
        budgeted = [] if skip_replay_append else enforce_tool_result_budget(raw_messages, verbatim_call_ids(executed))
        model_contents = model_visible_overrides(raw_messages, budgeted) if budgeted else {}
        budgeted_messages, model_contents, instruction_update = instruction_preflight.attach_rules(
            escape_tool_messages(list(budgeted)), model_contents, verbatim_call_ids(executed)
        )
        await _announce_unexecuted_results(executed, budgeted_messages, enriched_config)
        if budgeted_messages:
            # 多模态 loop：截图 / view_image 的路径在 ToolMessage 之后作为一条带原生
            # 图片块的 HumanMessage 进入下一轮；非多模态模型或无产图工具时为 None。
            # 读图、Pillow 压缩与对照组落库都是同步 IO，放到线程里免得卡住并发流。
            # 附图决定另发一帧落库，下一轮回放从当时的缓存重建（见 image_injection_replay）。
            outcome = await asyncio.to_thread(
                tool_image_injection,
                state,
                [tr for _, tr in executed],
                stream_id=str(enriched_meta.get("stream_id") or ""),
            )
            await announce_image_injection(outcome, enriched_config)
            if outcome is not None and outcome.message is not None:
                budgeted_messages = list(budgeted_messages) + [outcome.message]

        update: dict[str, Any] = {
            "messages": budgeted_messages,
            "tool_results": (
                state.get("tool_results", [])
                if skip_replay_append
                else state.get("tool_results", []) + [tr for _, tr in executed]
            ),
            **instruction_update,
            **proposal_scope_update,
            **harness_update,
        }
        if shell_scope_update is not None:
            update["project_instruction_shell_working_directories"] = shell_scope_update

        if skill_registry:
            touched_paths = extract_file_paths_from_results(executed)
            current_active = list(state.get("active_skills", []))

            if touched_paths:
                current_active = activate_skills_for_paths(
                    touched_paths,
                    skill_registry,
                    current_active,
                )

            previous_invoked = dict(state.get("invoked_skills", {}))
            new_invoked = extract_invoked_skills(executed, skill_registry, previous_invoked)
            if new_invoked != previous_invoked:
                update["invoked_skills"] = new_invoked
                # D5：原先派发失败会抛出节点，统一走 dispatch 后失败静默；SSE 不变。
                await dispatch(
                    CUSTOM_EVENT_SKILL_RUNTIME_STATE,
                    {"items": skill_runtime_payload(new_invoked)},
                )
                non_fork_names = {name for name, info in new_invoked.items() if not info.get("is_fork", False)}
                if non_fork_names:
                    current_active = list(set(current_active) | non_fork_names)

            if current_active != list(state.get("active_skills", [])):
                update["active_skills"] = current_active

            previous_allowed = list(state.get("skill_allowed_tools") or [])
            restrictions = resolve_tool_restrictions(executed, skill_registry, previous_allowed)
            if set(restrictions) != set(previous_allowed):
                update["skill_allowed_tools"] = restrictions

        await finish_definition_frames(state, update, executed, skill_registry or None, enriched_config, model_contents)
        # 子代理运行中收到的插话接在本批工具结果之后（在转义之后，系统写的分段标签不被转义）。
        append_steer_messages(state, update, config)
        return update

    return tool_node
