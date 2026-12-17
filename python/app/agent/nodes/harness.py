"""Harness(Agent Complex 档)的 start / end 节点与图路由判定。

铁律(docs/mode/Agent-Harness架构设计.md):辅助节点各用自拼临时消息调
LLM,**不向 ``state["messages"]`` 写完整对话**;只把压缩产物写独立 state
键,或以一条短消息(todo 指针 / 整改意见)回流主循环。review 节点在
``nodes/critic.py``(重写版)。

失败兜底:start 失败 → 降级 Lite(``harness=False``,主任务照跑);
end 失败 → 跳过总结。**任一辅助节点故障不得阻塞主任务。**
"""

import asyncio
import logging
from typing import Any, Optional

from app.agent.constants import (
    CUSTOM_EVENT_HARNESS_CHECKPOINT,
    CUSTOM_EVENT_HARNESS_PLAN,
    HARNESS_AUX_LLM_TIMEOUT_SECONDS,
    HARNESS_AUX_RETRY_BACKOFF_SECONDS,
    HARNESS_MIN_PLAN_TODOS,
    HARNESS_STATE_SCHEMA_VERSION,
    RETRY_SOURCE_HARNESS,
    TODO_STATUS_AWAITING_REVIEW,
    TODO_STATUS_IN_PROGRESS,
)
from app.agent.context.harness_llm import ROLE_PLANNER, harness_conversation_id, isolated_harness_llm
from app.agent.context.harness_store import public_snapshot, save_state_cas
from app.agent.context.memory_block import long_term_memory_block
from app.agent.context.planner_context import build_planner_context
from app.agent.context.project_instructions import project_instructions_block
from app.agent.context.tokens import context_tokens_from_usage
from app.agent.context.tool_turns import (
    pairing_log_fields,
    repair_pairing,
    validate_pairing,
)
from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.names import CUSTOM_EVENT_USAGE_UPDATE
from app.agent.harness_protocol import build_checkpoint, empty_evidence, normalize_plan_todos
from app.agent.llm_retry import ainvoke_with_retry
from app.agent.model_slots import SLOT_PLANNER, slot_model_or_agent
from app.agent.nodes.system_message import FOOT_HARNESS, system_message
from app.agent.orchestrator import generate_plan, plan_to_task_brief
from app.agent.prompts.harness_messages import harness_head, todo_pointer_text
from app.agent.prompts.harness_nodes import HARNESS_START_SYSTEM_PROMPT
from app.agent.state import AgentState
from app.llm.engine import LLMEngine
from app.primitives.config import RunnableConfig
from app.primitives.messages import BaseMessage, HumanMessage
from app.runtime.context import current_turn_id

logger = logging.getLogger(__name__)


async def dispatch_harness_event(
    name: str,
    payload: dict[str, Any],
    config: RunnableConfig | None,
) -> None:
    """派发一帧 harness 自定义事件(stream_routes 翻译为 SSE);失败静默——
    可观测性事件不能影响主任务。
    """
    await dispatch(name, payload)


async def dispatch_harness_usage(
    *,
    engine: LLMEngine,
    model_id: str,
    usage: dict[str, Any] | None,
    role: str,
    config: RunnableConfig | None,
) -> None:
    if not usage:
        return
    try:
        profile = await engine.get_model_profile(model_id)
        await dispatch_harness_event(
            CUSTOM_EVENT_USAGE_UPDATE,
            {
                "context_tokens": context_tokens_from_usage(usage),
                "context_window": int(profile.get("context_window", 0) or 0),
                "model_key": model_id,
                "call_tokens": context_tokens_from_usage(usage),
                "role": role,
            },
            config,
        )
    except Exception:
        logger.debug("Failed to dispatch Harness usage for %s", role, exc_info=True)


async def persist_harness_update(
    state: AgentState,
    update: dict[str, Any],
    config: Optional[RunnableConfig],  # noqa: UP045 — config 注入注解门禁
    *,
    lifecycle: str = "active",
) -> int | None:
    """Commit a Harness transition before exposing it to downstream nodes/UI."""
    merged = {**dict(state), **update}
    thread_id = thread_id_from_config(config)
    if not thread_id:
        # Pure node unit tests and isolated subgraphs have no durable thread identity.
        return None
    snapshot = save_state_cas(
        merged,
        thread_id=thread_id,
        expected_revision=int(state.get("harness_revision") or 0),
        lifecycle=lifecycle,
    )
    revision = int(snapshot["revision"])
    await dispatch_harness_event(
        CUSTOM_EVENT_HARNESS_CHECKPOINT,
        public_snapshot(snapshot) or {},
        config,
    )
    return revision


def todo_pointer_message(
    state: AgentState, plan_todos: list[dict], index: int, task_brief: str | None = None
) -> tuple[HumanMessage, dict[str, Any]]:
    """进入一个 todo 时的系统消息：说明书与进度在 head（只发变化），验收要求在 foot。

    *task_brief* 缺省时取 state 里的说明书；start 节点刚生成的还不在 state 里。
    """
    brief = str(state.get("task_brief") or "") if task_brief is None else task_brief
    head = harness_head(brief, plan_todos, index)
    return system_message(state, FOOT_HARNESS, todo_pointer_text(plan_todos, index), head=head)


def thread_id_from_config(config: RunnableConfig | None) -> str:
    """从 RunnableConfig 取 thread_id(辅助节点重试/审计的关联键)。"""
    if not isinstance(config, dict):
        return ""
    configurable = config.get("configurable")
    if isinstance(configurable, dict):
        return str(configurable.get("thread_id") or "")
    return ""


def _message_text(content: object) -> str:
    """把消息 content 归一为纯文本(多模态 / 结构化 content 统一 str 化)。"""
    return content if isinstance(content, str) else str(content)


def _latest_user_request(messages: list[BaseMessage]) -> str:
    """从(受控)上下文里取最近一条用户输入文本,作为 planner original_request。"""
    for msg in reversed(messages):
        if isinstance(msg, HumanMessage):
            return _message_text(msg.content)
    return ""


def make_start_node(engine: LLMEngine):
    """start 节点:把用户需求转成任务说明书(task_brief)+ 结构化 todos。

    复用 ``generate_plan``(planner 槽位,缺省回落 agent),system prompt
    换成扩展版(goal / constraints / success_criteria)。失败降级 Lite:
    返回 ``harness=False``,图路由回落现行 ReAct,主任务不受阻塞。
    """

    # noqa 原因：LangGraph 只认 `Optional[RunnableConfig]`，PEP 604 写法会被
    # 静默跳过 config 注入（见 test_node_config_annotations）。
    async def start_node(
        state: AgentState,
        config: Optional[RunnableConfig] = None,  # noqa: UP045
    ) -> dict:
        messages = list(state.get("messages", []))
        # 受控 planner 输入:截断/封顶,解除"规划器输入随 thread 体量膨胀"的耦合
        # (根因见 review-log;裸 messages[-5:] 会把上一轮大产物灌进 planner)。
        planner_messages = build_planner_context(messages)
        # 发送前配对校验(整改要求 §三 P0-2)。折平后理应不含任何工具结构,这里
        # 兜住"以后有人往 planner 上下文里加回工具消息"的回归——planner 是非流式
        # 调用且 0 重试,破损 payload 只会 400 后静默降级 Lite,很难被发现。
        planner_pairing = validate_pairing(planner_messages)
        if not planner_pairing.ok:
            logger.warning(
                "Planner context failed pairing validation; repairing before send | %s",
                pairing_log_fields(planner_pairing),
            )
            planner_messages, _ = repair_pairing(planner_messages)
        original_request = _latest_user_request(planner_messages)
        model_config = state.get("model_config", {})
        planner_model_key = slot_model_or_agent(model_config, SLOT_PLANNER)
        deep_memory = str(state.get("long_term_memory_deep") or "")
        planner_system_prompt = (
            f"{HARNESS_START_SYSTEM_PROMPT}{project_instructions_block(state.get('project_agent_instructions'))}"
        )
        if memory_block := long_term_memory_block(deep_memory):
            planner_system_prompt = f"{planner_system_prompt}\n\n{memory_block}"

        try:
            async with asyncio.timeout(HARNESS_AUX_LLM_TIMEOUT_SECONDS):
                # 辅助节点用独立重试预算(HARNESS_AUX_RETRY_BACKOFF_SECONDS=()，
                # 即 0 次重试快失败)：确定性 502 重发只是白等,失败本就降级 Lite,
                # 不应走主回答式可见退避(根因复盘见 review-log)。
                thread_id = thread_id_from_config(config)
                with isolated_harness_llm(
                    conversation_id=harness_conversation_id(
                        thread_id,
                        ROLE_PLANNER,
                        turn_id=str(current_turn_id.get() or state.get("iteration", 0)),
                    ),
                    role=ROLE_PLANNER,
                    system_content=planner_system_prompt,
                    messages=planner_messages,
                    model_key=planner_model_key,
                    project_instructions_fingerprint=str(state.get("project_agent_instructions_fingerprint") or ""),
                    global_memory=deep_memory,
                ):
                    plan = await ainvoke_with_retry(
                        lambda: generate_plan(
                            engine,
                            messages=planner_messages,
                            model_config=model_config,
                            original_request=original_request,
                            system_prompt=planner_system_prompt,
                        ),
                        source=RETRY_SOURCE_HARNESS,
                        config=config,
                        thread_id=thread_id,
                        model_key=planner_model_key,
                        backoff=HARNESS_AUX_RETRY_BACKOFF_SECONDS,
                    )
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Harness start node failed; degrading to Lite")
            return {"harness": False}

        # 编排必要性裁决(语义层,兜住枚举快路径漏掉的"你能做什么"之类):
        # planner 判定本输入不需要编排 → 本轮降级 Lite,agent 带完整历史直答,
        # 不产 plan 卡片、不进 review/end 循环。
        if plan.get("plan_needed") is False:
            logger.info(
                "Harness start judged no orchestration needed (%s); running Lite this turn",
                plan.get("skip_reason") or "no reason given",
            )
            return {"harness": False}

        planner_usage = plan.pop("_llm_usage", None)
        await dispatch_harness_usage(
            engine=engine,
            model_id=planner_model_key,
            usage=planner_usage,
            role=ROLE_PLANNER,
            config=config,
        )
        plan_todos = normalize_plan_todos(plan.get("todos", []))
        if len(plan_todos) < HARNESS_MIN_PLAN_TODOS:
            logger.info(
                "Harness start produced %d todos (<%d); task is not complex enough, degrading to Lite",
                len(plan_todos),
                HARNESS_MIN_PLAN_TODOS,
            )
            return {"harness": False}
        plan_todos[0]["status"] = TODO_STATUS_IN_PROGRESS
        plan_id = str(plan.get("plan_id") or "")
        evidence = empty_evidence(str(plan_todos[0].get("id") or ""), len(state.get("tool_results") or []))
        checkpoint = build_checkpoint(
            plan_id=plan_id,
            todo=plan_todos[0],
            index=0,
            evidence=evidence,
        )

        task_brief = plan_to_task_brief(plan)
        pointer, seen_update = todo_pointer_message(state, plan_todos, 0, task_brief)
        update = {
            "harness_schema_version": HARNESS_STATE_SCHEMA_VERSION,
            "plan_id": plan_id,
            "plan_todos": plan_todos,
            "execution_todos": {},
            "task_brief": task_brief,
            "current_todo_index": 0,
            "review_retry_count": 0,
            "reviewed_tool_results_count": len(state.get("tool_results") or []),
            "current_evidence_manifest": evidence,
            "current_todo_checkpoint": checkpoint,
            "todo_submissions": {},
            "review_history": {},
            # todo 指针以一条系统消息回流主循环(铁律允许的唯一写法)。
            "messages": [pointer],
            **seen_update,
        }
        try:
            revision = await persist_harness_update(state, update, config)
            if revision is not None:
                update["harness_revision"] = revision
        except Exception:
            logger.exception("Harness plan checkpoint failed; degrading to Lite")
            return {"harness": False}

        await dispatch_harness_event(
            CUSTOM_EVENT_HARNESS_PLAN,
            {
                "schema_version": HARNESS_STATE_SCHEMA_VERSION,
                "revision": update.get("harness_revision", 0),
                "plan": {**plan, "todos": plan_todos},
            },
            config,
        )
        return update

    return start_node


# ---------------------------------------------------------------------------
# 图路由判定(纯函数,graph.py 的条件边引用)
# ---------------------------------------------------------------------------


def route_entry(state: AgentState) -> str:
    """START 出口:Complex(harness)先经 start 建任务说明书,Lite 直进 agent。"""
    if state.get("task_builder") or state.get("manual_compact"):
        return "agent"
    if state.get("harness") and state.get("harness_resumed") and state.get("plan_todos"):
        todos = state.get("plan_todos") or []
        index = int(state.get("current_todo_index", 0))
        if index >= len(todos):
            return "harness_end"
        if todos[index].get("status") == TODO_STATUS_AWAITING_REVIEW:
            return "harness_review"
        return "agent"
    return "harness_start" if state.get("harness") else "agent"


def route_after_review(state: AgentState) -> str:
    """review 出口:全部 todo 完成 → 总结;否则回 agent(pass 推进 / fail 整改)。"""
    plan_todos = state.get("plan_todos") or []
    if state.get("current_todo_index", 0) >= len(plan_todos):
        return "harness_end"
    return "agent"


# Compatibility export: callers continue importing this factory from harness.
def make_end_node(engine: LLMEngine):
    """Create the completion node without introducing an import cycle."""
    from app.agent.nodes.harness_end import make_end_node as make_node

    return make_node(engine)
