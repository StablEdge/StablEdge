"""成员执行一张卡片：先占住他的持久实例（同步，忙就立刻告诉负责人），再在后台跑子图。

每个成员在这条办公室对话里是一个持久实例（宿主 ``subagent_instance`` 表，实例 id
``team:<角色 id>``），每次派活都接着上一轮的检查点做；对话删除时实例随之级联删除。
执行过程照常发 ``worker_*`` 事件，界面据此把成员的进度与结论画成成员自己的消息。
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from app.agent.context.audit import record_subagent_run
from app.agent.eventbus import constants as ebc
from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.names import CUSTOM_EVENT_WORKER_DONE, CUSTOM_EVENT_WORKER_SPAWNED
from app.agent.model_slots import SLOT_SUBAGENT, slot_model_or_agent
from app.agent.runtime.run_config import METADATA_PARENT_THREAD_ID
from app.agent.services.project_instruction_preflight import project_instruction_child_snapshot
from app.agent.subagent_store import SubagentStore, decode_checkpoint
from app.agent.team.ask_lead import ask_lead, asked_question, this_run
from app.agent.team.checkpoint_images import trim_member_checkpoint_images
from app.agent.team.constants import (
    EVENT_CANCELLED,
    EVENT_DELIVERED,
    EVENT_FAILED,
    EVENT_QUESTION,
    MEMBER_INSTANCE_PREFIX,
    MEMBER_RESULT_PREVIEW_CHARS,
    PIPELINE_TEAM,
    TASK_SUMMARY_CHARS,
)
from app.agent.team.group_log import GROUP_LOG_KEY, group_context
from app.agent.team.inbox import with_inbox
from app.agent.team.knowledge_tool import create_role_knowledge_tool
from app.agent.team.member_scope import member_scope
from app.agent.team.policy import grant_tools, role_grants
from app.agent.team.prompts import member_system_prompt
from app.agent.team.role_memory import create_role_memory_tool
from app.agent.team.submit_tool import submission, submit_task
from app.agent.team.team_runs import MemberJob
from app.agent.team.workspace_notes import ROUTING_KEY as WORKSPACE_ROUTING_KEY
from app.agent.team.workspace_notes import member_note, workspace_epoch
from app.llm.proxy.context import REQUEST_PURPOSE_SUBAGENT, isolated_llm_child_context
from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool
from app.runtime.context import browser_scope_override, current_project_instructions
from app.tools.delegate import _resolve_subagent_vision
from app.tools.delegate_cancel import SubagentCancelled, await_subagent_task
from app.tools.delegate_constants import SUBAGENT_CONVERSATION_KIND
from app.tools.delegate_contracts import SUBAGENT_THREAD_PREFIX, _build_subagent_initial_state, subagent_recursion_limit
from app.tools.delegate_stream import consume_subagent_events

logger = logging.getLogger(__name__)


def member_instance_id(member_id: str) -> str:
    return f"{MEMBER_INSTANCE_PREFIX}{member_id}"


def member_thread_id(parent_thread_id: str, member_id: str) -> str:
    """成员在这条对话里的隐藏线程 id：同一对话同一成员恒定。"""
    digest = hashlib.sha256(f"{parent_thread_id}\0team\0{member_id}".encode()).hexdigest()[:24]
    return f"{SUBAGENT_THREAD_PREFIX}team-{digest}"


def _child_worker_id(instance_id: str, model_key: str, rules_fingerprint: str) -> str:
    worker = f"{instance_id}:model:{hashlib.sha256(model_key.encode()).hexdigest()[:12]}"
    if rules_fingerprint:
        worker = f"{worker}:rules:{hashlib.sha256(rules_fingerprint.encode()).hexdigest()[:12]}"
    return worker


def final_text(result: dict[str, Any]) -> str:
    messages = this_run(list(result.get("messages") or []))
    content = getattr(messages[-1], "content", "") if messages else ""
    return (content if isinstance(content, str) else str(content)).strip()[:TASK_SUMMARY_CHARS]


def working_tools(base_tools: list[BaseTool], member: dict[str, Any], job: MemberJob, thread_id: str) -> list[BaseTool]:
    """白名单内的工具与角色记忆、私有资料，都带收件箱。"""
    granted = grant_tools(base_tools, role_grants(member.get("tools") or [], str(member.get("capability") or "")))
    own = [create_role_memory_tool(str(member["id"])), create_role_knowledge_tool(str(member["id"]))]
    return [with_inbox(tool, job, thread_id) for tool in [*granted, *own]]


def member_tools(
    base_tools: list[BaseTool], member: dict[str, Any], job: MemberJob, thread_id: str, extra: Sequence[BaseTool] = ()
) -> list[BaseTool]:
    """成员的工具面：干活的工具 + 交付 + 向负责人提问 + 问同事；不含派活与询问用户。"""
    return [*working_tools(base_tools, member, job, thread_id), submit_task, ask_lead, *extra]


@dataclass
class MemberLaunch:
    spec: dict[str, Any]
    team: dict[str, Any]
    meta: dict[str, Any]
    config: RunnableConfig
    parent_thread_id: str
    worker_id: str
    task: str
    sub_model: str
    acquired: dict[str, Any]
    project_snapshot: dict[str, Any]
    briefed_task: str
    group_seen_id: str
    #: 回答同事提问的那一小段不发 ``worker_*`` 事件，群聊里不出成员气泡。
    quiet: bool = False

    @property
    def instance_id(self) -> str:
        return member_instance_id(str(self.spec["id"]))

    @property
    def instance_thread_id(self) -> str:
        return member_thread_id(self.parent_thread_id, str(self.spec["id"]))

    @property
    def fingerprint(self) -> str:
        return str(self.project_snapshot.get("fingerprint") or "")

    def worker_fields(self) -> dict[str, Any]:
        return {
            "worker_id": self.worker_id,
            "title": self.task[:80],
            "agent_name": self.spec.get("name"),
            "model_key": self.sub_model,
            "capability": self.spec.get("capability"),
            "instance_id": self.instance_id,
            "instance_thread_id": self.instance_thread_id,
            "parent_thread_id": self.parent_thread_id,
        }

    async def emit(self, event_name: str, data: dict[str, Any]) -> None:
        if self.quiet:
            return
        await dispatch(event_name, {**data, **self.worker_fields()})


async def prepare_member(
    store: SubagentStore,
    *,
    spec: dict[str, Any],
    team: dict[str, Any],
    config: RunnableConfig,
    parent_thread_id: str,
    worker_id: str,
    task: str,
    note: str = "",
) -> MemberLaunch:
    """占住成员实例并拼好这次的任务；成员正忙时抛异常，由负责人换人或稍后再派。"""
    meta: dict[str, Any] = dict(config.get("metadata") or {})
    sub_model = str(spec.get("model") or "") or slot_model_or_agent(meta.get("model_config", {}), SLOT_SUBAGENT)
    project_snapshot = project_instruction_child_snapshot(meta, current_project_instructions.get())
    instance_id = member_instance_id(str(spec["id"]))
    acquired = await store.acquire(
        parent_thread_id=parent_thread_id,
        instance_id=instance_id,
        agent_name=str(spec.get("name") or ""),
        capability=str(spec.get("capability") or ""),
        child_thread_id=member_thread_id(parent_thread_id, str(spec["id"])),
        run_id=worker_id,
        model_key=sub_model,
        rules_fingerprint=str(project_snapshot.get("fingerprint") or ""),
    )
    routing = acquired.get("routing") if isinstance(acquired.get("routing"), dict) else {}
    group_news, group_seen_id = group_context(
        list(team.get(GROUP_LOG_KEY) or []), str(spec["id"]), str(routing.get("group_seen_id") or ""), task
    )
    moved = member_note(team, routing, has_history=bool(decode_checkpoint(acquired.get("state"))))
    briefing = "\n\n".join(part for part in (moved, group_news, note) if part)
    return MemberLaunch(
        spec=spec,
        team=team,
        meta=meta,
        config=config,
        parent_thread_id=parent_thread_id,
        worker_id=worker_id,
        task=task,
        sub_model=sub_model,
        acquired=acquired,
        project_snapshot=project_snapshot,
        briefed_task=f"{briefing}\n\n## 这次的任务\n{task}" if briefing else task,
        group_seen_id=group_seen_id,
    )


async def run_graph(launch: MemberLaunch, engine: Any, tools: list[BaseTool], skill_registry: Any) -> dict:
    from app.agent.graph import build_agent_graph

    max_iterations: int = launch.meta.get("max_iterations", 0)
    with isolated_llm_child_context(
        kind=SUBAGENT_CONVERSATION_KIND,
        worker_id=_child_worker_id(launch.instance_id, launch.sub_model, launch.fingerprint),
        purpose=REQUEST_PURPOSE_SUBAGENT,
    ) as conversation_namespace:
        sub_graph = build_agent_graph(
            engine,
            tools,
            skill_registry=skill_registry,
            system_prompt_override=member_system_prompt(launch.team, launch.spec),
            pipeline_override=PIPELINE_TEAM,
        )
        initial_state = _build_subagent_initial_state(
            restored_state=decode_checkpoint(launch.acquired.get("state")),
            task=launch.briefed_task,
            spec_skills=[],
            capability=str(launch.spec.get("capability") or ""),
            active_skills=[],
            max_iterations=max_iterations,
            model_config=launch.meta.get("model_config", {}),
            sub_model=launch.sub_model,
            sub_supports_vision=await _resolve_subagent_vision(launch.sub_model),
            worker_id=launch.worker_id,
            instance_thread_id=launch.instance_thread_id,
            instance_label=launch.instance_id,
            parent_thread_id=launch.parent_thread_id,
            project_snapshot=launch.project_snapshot,
            project_fingerprint=launch.fingerprint,
        )
        run_config = {
            "configurable": {"thread_id": f"{SUBAGENT_THREAD_PREFIX}{conversation_namespace}"},
            "recursion_limit": subagent_recursion_limit(max_iterations),
            "metadata": {
                ebc.META_WORKER_ID: launch.worker_id,
                ebc.META_SUBAGENT_INSTANCE_ID: launch.instance_thread_id,
                ebc.META_SUBAGENT_CAPABILITY: launch.spec.get("capability"),
                ebc.META_SUBAGENT_NAME: launch.spec.get("name"),
                ebc.META_SUBAGENT_LABEL: launch.instance_id,
                METADATA_PARENT_THREAD_ID: launch.parent_thread_id,
            },
        }
        # 成员是持久实例，浏览器会话跟着它的线程走，两轮之间不清。
        with (
            browser_scope_override(launch.instance_thread_id),
            member_scope(launch.instance_id, launch.parent_thread_id),
        ):
            run_task = asyncio.create_task(
                consume_subagent_events(
                    sub_graph, initial_state, run_config, worker_id=launch.worker_id, emit=launch.emit
                )
            )
            return await await_subagent_task(launch.parent_thread_id, launch.worker_id, run_task)


def _outcome(result: dict[str, Any]) -> dict[str, Any]:
    question = asked_question(list(result.get("messages") or []))
    if question:
        return {"type": EVENT_QUESTION, "question": question}
    submitted = submission(list(result.get("messages") or []))
    if submitted is None:
        return {"type": EVENT_DELIVERED, "ticked": False, "summary": final_text(result), "files": [], "missing": True}
    return {"type": EVENT_DELIVERED, **submitted}


def _speech(outcome: dict[str, Any]) -> str:
    return str(outcome.get("question") or outcome.get("summary") or "")


async def commit_member(store: SubagentStore, launch: MemberLaunch, result: dict, speech: str) -> dict[str, Any]:
    """把这一段的检查点存回成员实例，下次接着做。"""
    messages = result.get("messages")
    if isinstance(messages, list):
        trimmed = trim_member_checkpoint_images(messages)
        if trimmed is not messages:
            result = {**result, "messages": trimmed}
    return await store.commit(
        parent_thread_id=launch.parent_thread_id,
        instance_id=launch.instance_id,
        run_id=launch.worker_id,
        expected_revision=int(launch.acquired.get("revision", 0)),
        state=result,
        routing={
            "display_name": str(launch.spec.get("name") or ""),
            "last_task": launch.task[:500],
            "continuation_summary": speech[:1200],
            "status": "idle",
            "group_seen_id": launch.group_seen_id,
            WORKSPACE_ROUTING_KEY: workspace_epoch(launch.team),
        },
        model_key=launch.sub_model,
        rules_fingerprint=launch.fingerprint,
    )


async def release_member(store: SubagentStore, launch: MemberLaunch) -> None:
    try:
        await store.release(parent_thread_id=launch.parent_thread_id, instance_id=launch.instance_id, run_id=launch.worker_id)
    except Exception:
        logger.exception("Failed to release team member instance")


async def execute_member(
    launch: MemberLaunch, *, engine: Any, base_tools: list[BaseTool], skill_registry: Any, store: SubagentStore,
    job: MemberJob, extra_tools: Sequence[BaseTool] = (),
) -> dict[str, Any]:
    """在后台跑完这张卡片，返回交给负责人的结果（交付 / 提问 / 失败 / 被中止）。整轮取消照常向上抛。"""
    name = str(launch.spec.get("name") or "")
    await launch.emit(CUSTOM_EVENT_WORKER_SPAWNED, {"task": launch.task})
    try:
        tools = member_tools(base_tools, launch.spec, job, launch.parent_thread_id, extra_tools)
        result = await run_graph(launch, engine, tools, skill_registry)
        outcome = _outcome(result)
        committed = await commit_member(store, launch, result, _speech(outcome))
        await launch.emit(
            CUSTOM_EVENT_WORKER_DONE,
            {
                "answer": _speech(outcome)[:MEMBER_RESULT_PREVIEW_CHARS],
                "success": True,
                "asks_lead": outcome["type"] == EVENT_QUESTION,
                "iterations": result.get("iteration", 0),
                "revision": committed.get("revision"),
            },
        )
        record_subagent_run(
            thread_id=launch.parent_thread_id,
            worker_id=launch.worker_id,
            agent_name=name,
            iterations=result.get("iteration", 0),
            success=True,
        )
        return outcome
    except (Exception, asyncio.CancelledError) as error:
        cancelled = isinstance(error, SubagentCancelled | asyncio.CancelledError)
        (logger.info if cancelled else logger.exception)("Team member ended: %s", type(error).__name__)
        await release_member(store, launch)
        await launch.emit(
            CUSTOM_EVENT_WORKER_DONE,
            {
                "answer": "" if cancelled else str(error),
                "success": False,
                "cancelled": cancelled,
                "error_type": type(error).__name__,
            },
        )
        record_subagent_run(
            thread_id=launch.parent_thread_id,
            worker_id=launch.worker_id,
            agent_name=name,
            success=False,
            error_type=type(error).__name__,
            error_text=str(error),
        )
        if isinstance(error, asyncio.CancelledError):
            raise
        if cancelled:
            return {"type": EVENT_CANCELLED}
        return {"type": EVENT_FAILED, "error": str(error)[:TASK_SUMMARY_CHARS]}
