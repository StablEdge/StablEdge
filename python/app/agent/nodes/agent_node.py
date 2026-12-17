"""Agent LLM node and its message-preprocessing pipeline."""

import logging
from functools import partial
from typing import Any, Optional

from app.agent.constants import (
    CUSTOM_EVENT_CACHE_EPOCH,
    CUSTOM_EVENT_RECOVERABLE_MODEL_FAILURE,
)
from app.agent.context.audit import (
    STAGE_FINAL_PAYLOAD,
    STAGE_POST_COMPACT,
    STAGE_PRE_COMPACT,
    record_snapshot,
    record_turn,
)
from app.agent.context.background_compact_constants import UNANCHORED_MESSAGE_KEY
from app.agent.context.cache_boundary import (
    cache_boundary_coordinator,
    history_prefix_drifted,
)
from app.agent.context.cache_boundary_persist import persist_main_cache_decision
from app.agent.context.subagent_cache import request_cache_namespace
from app.agent.context_fork import active_fork
from app.agent.llm_retry import LLMRetryExhausted
from app.agent.model_recovery import (
    build_recoverable_compact_update,
    recoverable_failure_payload,
)
from app.agent.model_slots import SLOT_AGENT, slot_model
from app.agent.nodes.agent_node_background_compact import compact_event_name
from app.agent.nodes.agent_node_cycle import compact_persistence_fields, enter_request_cycle
from app.agent.nodes.agent_node_fork import (
    main_cache_namespace,
    main_prefix_request,
    prepare_request,
    remember_main_request,
)
from app.agent.nodes.agent_node_invoke import (
    MainCall,
    MainCallContext,
    context_window_lookup,
    invoke_main_call,
)
from app.agent.nodes.agent_node_support import (
    _autocompact_trigger_ratio,
    _emit_compact_event,
    _finalize_agent_usage,
    _maybe_compact,
    _preflight_boundary_pending,
)
from app.agent.nodes.agent_node_usage import usage_labels
from app.agent.nodes.agent_subagent_catalog import (
    available_subagents_message,
    worker_event_fields,
)
from app.agent.nodes.agent_subagent_catalog import (
    subagent_context as resolve_subagent_context,
)
from app.agent.nodes.manual_compact import finish_manual_compact, is_manual_compact
from app.agent.primary_recheck import sticky_failover_fields, turn_model
from app.agent.prompts import PromptBuilder
from app.agent.services.empty_args_guard import raise_if_empty_args_loop
from app.agent.services.invalid_tool_args import restore_invalid_tool_calls
from app.agent.services.skill_runtime import preheat_skills
from app.agent.services.tool_call_utils import normalize_tool_calls
from app.agent.skill_result_retry import apply_withheld_to_update
from app.agent.state import AgentState, build_agent_state_update
from app.agent.team.policy import direct_dispatch_message, direct_dispatch_pending
from app.llm.engine import LLMEngine
from app.llm.proxy.context import current_conversation_id
from app.primitives.config import RunnableConfig
from app.primitives.messages import AIMessage, SystemMessage
from app.primitives.tools import BaseTool
from app.runtime.context import current_agent_iteration, current_thread_id
from app.skills.registry import SkillRegistry

logger = logging.getLogger(__name__)
_build_state_update = build_agent_state_update


async def _available_subagents_message(
    state: AgentState | dict[str, Any],
    config: RunnableConfig | None,
) -> SystemMessage | None:
    return await available_subagents_message(state, config)


def make_agent_node(
    engine: LLMEngine,
    tools: list[BaseTool],
    prompt_builder: PromptBuilder,
    skill_registry: SkillRegistry | None = None,
):
    """Create the LangGraph agent (LLM) node function."""

    # noqa 原因：LangGraph 的 config 注入白名单只认 `Optional[RunnableConfig]`
    # 字符串形式，PEP 604 写法会被静默跳过注入（见 test_node_config_annotations）。
    async def agent_node(
        state: AgentState,
        config: Optional[RunnableConfig] = None,  # noqa: UP045
    ) -> dict:
        raise_if_empty_args_loop(state)  # 本轮同一工具连续空参数到上限：以明确错误结束，不再调模型
        if direct_dispatch_pending(state):
            return {"messages": [direct_dispatch_message(state)], "iteration": state.get("iteration", 0) + 1}
        base_model_id = slot_model(state.get("model_config", {}), SLOT_AGENT)
        model_id, failover_tried = turn_model(state, base_model_id)
        current_messages = list(state["messages"])

        preheated_active = preheat_skills(
            current_messages,
            list(state.get("active_skills", [])),
            skill_registry,
        )

        effective_state = dict(state)
        if preheated_active != list(state.get("active_skills", [])):
            effective_state["active_skills"] = preheated_active

        thread_id = current_thread_id.get() or ""
        subagent_context = resolve_subagent_context(effective_state, config)
        instance_thread_id = subagent_context["instance_thread_id"]
        effective_thread_id = instance_thread_id or thread_id
        is_subagent = bool(instance_thread_id or subagent_context["worker_id"])
        forked = active_fork(config)
        record_snapshot(STAGE_PRE_COMPACT, current_messages, thread_id=thread_id)
        # 压缩摘要沿用不压缩时本次要发的请求，命中主对话的 prompt cache（见 compact_main_prefix）。
        main_prefix = partial(
            main_prefix_request,
            forked,
            engine,
            tools,
            prompt_builder,
            effective_state,
            current_messages,
            model_id,
            config,
            _available_subagents_message,
            cache_namespace=main_cache_namespace(instance_thread_id, thread_id),
            cache_epoch=int(state.get("cache_epoch", 1) or 1),
        )

        (
            current_messages,
            compacted,
            _compact_succeeded,
            compact_failure_count,
            compact_recoverable,
            compact_payload,
        ) = await _maybe_compact(
            current_messages, effective_state, engine, skill_registry, config=config, main_prefix=main_prefix
        )
        if compact_recoverable:
            content = (
                "当前 Complex todo 的上下文连续压缩失败，已安全暂停以避免撞上模型上下文上限。"
                "结构化 checkpoint 已保留；请重试、切换更大上下文模型或缩小当前任务范围。"
            )
            return {
                "recoverable_model_failure": True,
                "recoverable_context_failure": True,
                "compact_failure_count": compact_failure_count,
                # 恢复提示不走 token 流、前端没有对应 segment，不能当后台压缩的切点。
                "messages": [AIMessage(content=content, additional_kwargs={UNANCHORED_MESSAGE_KEY: True})],
            }
        if compacted:
            record_snapshot(STAGE_POST_COMPACT, current_messages, thread_id=thread_id)

        current_messages, cycle_update, reissued = await enter_request_cycle(
            effective_state,
            current_messages,
            prompt_builder=prompt_builder,
            thread_id=thread_id,
            standalone=forked is None and not is_subagent,
            reissue=compacted and not is_manual_compact(state, is_subagent=is_subagent, forked=forked is not None),
            skill_registry=skill_registry,
        )

        capture: dict[str, Any] = {}
        prepared = await prepare_request(
            forked,
            capture,
            engine,
            tools,
            prompt_builder,
            effective_state,
            current_messages,
            model_id,
            config,
            _available_subagents_message,
        )
        _llm, enriched_tools, wire_history_messages, _llm_messages, system_content, current_snapshot = prepared
        previous_structure_fingerprint = state.get("structure_fingerprint", "")
        preflight_boundary_pending = _preflight_boundary_pending(state)
        prefix_drifted = history_prefix_drifted(state.get("cache_snapshot"), wire_history_messages)
        if prefix_drifted:
            logger.warning(
                "cache prefix drift detected, rotating epoch: base_epoch=%s messages=%s",
                state.get("cache_epoch", 1),
                len(wire_history_messages),
            )
        base_namespace = instance_thread_id or current_conversation_id.get() or thread_id
        request_role = (
            f"subagent:{subagent_context['capability'] or 'unknown'}"
            if is_subagent
            else ("executor" if state.get("harness") else "agent")
        )
        decision = cache_boundary_coordinator.decide(
            namespace=request_cache_namespace(effective_state, current_snapshot, base=base_namespace),
            current_epoch=state.get("cache_epoch", 1),
            previous_snapshot=state.get("cache_snapshot"),
            current_snapshot=current_snapshot,
            previous_structure_fingerprint=previous_structure_fingerprint,
            preflight_reasons=(list(state.get("cache_boundary_reasons") or []) if preflight_boundary_pending else []),
            preflight_already_applied=preflight_boundary_pending,
            history_rewritten=compacted,
            history_prefix_drift=prefix_drifted,
            compacted=compacted,
            role=request_role,
        )
        persisted_before_llm = False
        if not is_subagent:
            persisted_before_llm = await persist_main_cache_decision(
                decision,
                thread_id=thread_id,
            )
        if compact_payload is not None:
            await _emit_compact_event(
                compact_event_name(compact_payload),
                {
                    **compact_payload,
                    **compact_persistence_fields(effective_state, reissued),
                    "cache_epoch": decision.final_epoch,
                    **worker_event_fields(effective_state, config),
                },
                config,
            )
        if not state.get("cache_epoch_announced") or decision.boundary_changed:
            await _emit_compact_event(
                CUSTOM_EVENT_CACHE_EPOCH,
                {
                    "cache_epoch": decision.final_epoch,
                    "context_meta": decision.context_meta,
                    "boundary_reasons": list(decision.boundary_reasons),
                    "persisted_before_llm": persisted_before_llm,
                    **worker_event_fields(effective_state, config),
                },
                config,
            )

        if is_manual_compact(state, is_subagent=is_subagent, forked=forked is not None):
            # 压缩与 cache 边界都已提交，主动压缩轮到此为止，不调主模型。
            update = await finish_manual_compact(
                state=effective_state,
                current_messages=current_messages,
                compacted=compacted,
                engine=engine,
                model_id=model_id,
                config=config,
            )
            update["cache_epoch"] = decision.final_epoch
            update["structure_fingerprint"] = current_snapshot.structure_fingerprint
            update["cache_snapshot"] = current_snapshot.to_dict()
            update["scope_changed"] = False
            update["cache_epoch_announced"] = True
            update["compact_failure_count"] = compact_failure_count
            update.update(cycle_update)
            return update

        record_snapshot(
            STAGE_FINAL_PAYLOAD,
            current_messages,
            thread_id=thread_id,
            system_content=system_content,
        )

        # 守护重试（问题 1B）：瞬时错误（超时/断连/网关 5xx）按退避原样重发，每次重试经 llm_retry 事件可观测；
        # 非瞬时错误或重试耗尽则原样抛出，由 stream_routes 的 error 帧兜底可见。绝不再伪造 AIMessage 静默
        # 终结——dev 实测该假消息从不经过 token 流，前端表现为"静默死亡"。
        #
        # 分块纠偏（tool_use 静默中断修复 P1）：输出截断类失败（max_tokens_truncated 非瞬时；
        # incomplete_tool_call 普通重试耗尽后仍残缺）原样重发无效，由 ainvoke_with_truncation_repair
        # 注入内部纠偏消息（骨架 + file_modify 分块补全）后重发；超限原样抛出。兜底切换 / 断网轮询 /
        # 前缀冲突自愈见 agent_node_invoke，撞输出上限续写 / 降档（P-040c）见 agent_node_send。
        call_ctx = MainCallContext(
            thread_id=thread_id,
            persist=not is_subagent,
            config=config,
            event_fields=worker_event_fields(effective_state, config),
            compacted=compacted,
            namespace_for=lambda snap: request_cache_namespace(effective_state, snap, base=base_namespace),
            role=request_role,
            usage=usage_labels(effective_state, subagent_context, effective_thread_id),
        )
        initial_call = MainCall(model_id, prepared, decision, capture, persisted_before_llm)
        iteration_token = current_agent_iteration.set(state.get("iteration", 0))
        try:
            resp, main_call, failover_tried = await invoke_main_call(
                call_ctx,
                initial_call,
                prepare=lambda key, cap: prepare_request(
                    forked,
                    cap,
                    engine,
                    tools,
                    prompt_builder,
                    effective_state,
                    current_messages,
                    key,
                    config,
                    _available_subagents_message,
                ),
                failover=forked is None,
                tried=failover_tried,
                window_of=context_window_lookup(engine),
            )
        except LLMRetryExhausted as exc:
            if not compacted:
                raise
            # 压缩后的 authoritative handoff 已形成；兜底切换也失败时保留 handoff 交给恢复卡。
            failed_call = call_ctx.current or initial_call
            await _emit_compact_event(
                CUSTOM_EVENT_RECOVERABLE_MODEL_FAILURE,
                {
                    **recoverable_failure_payload(exc, thread_id=effective_thread_id, model_key=failed_call.model_id),
                    **worker_event_fields(effective_state, config),
                },
                config,
            )
            recovery_update = build_recoverable_compact_update(current_messages, state.get("iteration", 0))
            apply_withheld_to_update(recovery_update, current_messages, call_ctx.withheld_ids)  # Q279：同成功路径
            recovery_update["cache_epoch"] = failed_call.decision.final_epoch
            recovery_update["structure_fingerprint"] = failed_call.snapshot.structure_fingerprint
            recovery_update["cache_snapshot"] = failed_call.snapshot.to_dict()
            recovery_update["scope_changed"] = False
            recovery_update["cache_epoch_announced"] = True
            recovery_update.update(cycle_update)
            return recovery_update
        finally:
            current_agent_iteration.reset(iteration_token)
        model_id, prepared, decision, capture = (
            main_call.model_id,
            main_call.prepared,
            main_call.decision,
            main_call.capture,
        )
        enriched_tools, system_content = prepared.enriched_tools, prepared.system_content
        current_snapshot = main_call.snapshot

        restore_invalid_tool_calls(resp)
        if hasattr(resp, "tool_calls") and resp.tool_calls:
            iteration_token = current_agent_iteration.set(state.get("iteration", 0))
            try:
                resp.tool_calls = normalize_tool_calls(list(resp.tool_calls))
            finally:
                current_agent_iteration.reset(iteration_token)
            if not is_subagent:
                remember_main_request(
                    capture=capture,
                    thread_id=thread_id,
                    model_id=model_id,
                    history=current_messages,
                    prepared=prepared,
                    response=resp,
                    cache_epoch=decision.final_epoch,
                    compact_trigger_ratio=_autocompact_trigger_ratio(effective_state, config),
                )

        record_turn(
            thread_id=thread_id,
            turn=state.get("iteration", 0),
            model_key=model_id,
            system_prompt=system_content,
            tools=enriched_tools,
            input_messages=current_messages,
            output_content=getattr(resp, "content", ""),
            output_tool_calls=list(getattr(resp, "tool_calls", []) or []),
        )

        update = build_agent_state_update(
            resp,
            current_messages,
            compacted,
            state.get("iteration", 0),
        )
        apply_withheld_to_update(update, current_messages, call_ctx.withheld_ids)  # Q279：占位文本写回历史
        update["cache_epoch"] = decision.final_epoch
        update["structure_fingerprint"] = current_snapshot.structure_fingerprint
        update["cache_snapshot"] = current_snapshot.to_dict()
        update["scope_changed"] = False
        update["cache_epoch_announced"] = True
        update["compact_failure_count"] = compact_failure_count
        update["recoverable_context_failure"] = False
        update.update(cycle_update)
        update.update(sticky_failover_fields(base_model_id, model_id, failover_tried))

        if preheated_active != list(state.get("active_skills", [])):
            update["active_skills"] = preheated_active

        await _finalize_agent_usage(
            update=update,
            state=effective_state,
            current_messages=current_messages,
            response=resp,
            engine=engine,
            model_id=model_id,
            compacted=compacted,
            effective_thread_id=effective_thread_id,
            subagent=subagent_context,
            config=config,
        )

        return update

    return agent_node
