"""单次子代理 run 的执行生命周期（事件外发、子图运行、收尾释放）；前置资源由 ``delegate.py`` 准备。"""

from __future__ import annotations

import asyncio
import contextvars
import logging
from contextlib import nullcontext
from dataclasses import dataclass, field
from typing import Any

from app.agent.context.audit import record_subagent_run
from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.names import CUSTOM_EVENT_WORKER_SPAWNED, CUSTOM_EVENT_WORKER_STATE
from app.agent.eventbus.scope import has_target
from app.agent.prompts.definition_keys import FROM_MAIN
from app.agent.subagent_runtime import delivery, inbox, lifecycle, registry
from app.agent.subagent_store import SubagentStore
from app.agent.subagents import SubAgentSpec
from app.llm.proxy.context import REQUEST_PURPOSE_SUBAGENT, isolated_llm_child_context
from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool
from app.runtime.context import browser_scope_override, current_thread_id, fs_scope_override
from app.tools import delegate_admission as admission
from app.tools import delegate_background_launch as bg_launch
from app.tools import delegate_branch, delegate_fork, delegate_worktree
from app.tools import delegate_constants as dc
from app.tools import delegate_run_steps as steps
from app.tools.delegate_cancel import SubagentCancelled, await_subagent_task
from app.tools.delegate_fork import ForkRun
from app.tools.delegate_result import final_subagent_answer
from app.tools.delegate_run_config import child_worker_id, digest, graph_config
from app.tools.delegate_stream import consume_subagent_events
from app.tools.delegate_support import _discard_browser_scope, discard_forgotten_scope

logger = logging.getLogger(__name__)

registry.add_forget_hook(lambda idle: discard_forgotten_scope(idle, dc.SUBAGENT_CAPABILITY_OPERABLE))


@dataclass
class SubagentRun:
    """一次已完成前置准备、待执行的子代理 run。"""

    engine: Any
    skill_registry: Any
    store: SubagentStore
    spec: SubAgentSpec
    name: str
    task: str
    display_title: str
    config: RunnableConfig
    meta: dict[str, Any]
    worker_id: str
    parent_thread_id: str
    instance_id: str
    instance_thread_id: str
    uses_instance: bool
    background: bool
    spawn_key: str
    sub_model: str
    sub_tools: list[BaseTool]
    sub_prompt: str | None
    sub_supports_vision: bool
    project_snapshot: dict[str, Any]
    project_fingerprint: str
    fork_run: ForkRun | None = None
    worktree: delegate_worktree.WorktreeRun | None = None
    # 在沙箱里跑；池满时 worktree 先为空、``queued`` 拿着排队票，开跑前等到槽位。
    isolated: bool = False
    #: 沙箱分支短名（主 Agent 建的或自动的 ``task-…``）；续跑时派回同一分支。
    branch: str = ""
    #: 沙箱所在仓库（相对执行根目录，主 Agent 传的 ``repo``）；空 = 宿主推断。
    repo: str = ""
    queued: delegate_worktree.SandboxQueued | None = None
    # 占着本对话「直接写主工作区」的名额，结束时归还。
    direct: bool = False
    #: 判定直接开时预留了一个后台名额、还没登记进后台；没开成时归还，登记后转正。
    background_reserved: bool = False
    #: 已外发 ``worker_spawned``：开跑前失败要补 ``worker_done`` 收尾（排队派发会先亮卡片，#26）。
    card_shown: bool = False
    #: 派发那一轮的取消事件，在派发时（同步地）取下：排队的后台任务开始等之前那一轮可能已收尾注销。
    turn_cancel: asyncio.Event | None = None
    acquired: dict[str, Any] = field(default_factory=dict)
    restored_state: dict[str, Any] = field(default_factory=dict)
    worktree_summary: dict[str, Any] | None = None
    # 插话 / 主子对话 / 用户对话（方案 §2.2–§2.5）；resumable 的 run 交付后留作续跑模板。
    steerable: bool = False
    dialog: bool = False
    interactive: bool = False
    resumable: bool = False
    #: 本轮任务来自主 Agent（main）还是用户在标签页里的续聊（user），写进 head 的 from。
    source: str = FROM_MAIN
    #: 报告归属的 worker：续跑时是实例第一轮的 worker_id，答复追加到同一份报告。
    report_id: str = ""
    #: 派发时的请求上下文（工作区范围、无人值守档等）；用户在标签页里续聊时在它里面跑。
    context: contextvars.Context | None = None
    #: 派发时未脱开本轮的 context（本轮总线、run 栈）：后台子代理在本轮还活着时经它把事件发回本轮，
    #: 同改造前用本轮 config 派发。本轮结束后总线已关，事件由 ``route_event`` 收进后台缓冲。
    #: 主 Agent 追问续跑时在 ``emit_spawned`` 里换成追问那一轮的（同改造前续跑换上新 config）。
    stream_context: contextvars.Context | None = None
    unseen_steers: list[Any] = field(default_factory=list)
    #: 交付时子图的记忆（只留可持久化的键），续跑时作为下一轮的 ``restored_state``。
    final_state: dict[str, Any] = field(default_factory=dict)
    #: 续跑开始时报告的样子；这一轮失败退回上一轮时，报告也恢复成它。
    report_snapshot: Any = None

    @property
    def report_key(self) -> str:
        return self.report_id or self.worker_id

    @property
    def model_task(self) -> str:
        return f"{self.worktree.brief()}\n\n{self.task}" if self.worktree else self.task

    async def emit(self, event_name: str, data: dict, sse_type: str | None = None) -> None:
        payload = {
            **data,
            "capability": self.spec.capability,
            "instance_id": self.instance_id or None,
            "instance_thread_id": self.instance_thread_id,
            "parent_thread_id": self.parent_thread_id,
        }
        if bg_launch.route_event(self.background, self.spawn_key, self.parent_thread_id, event_name, payload, sse_type):
            self.stream_context = None  # 本轮已结束：不再持有它的总线
            return
        if self.background and self.stream_context is not None:
            send = dispatch(event_name, payload)
            await asyncio.create_task(send, context=self.stream_context.copy())
            return
        await dispatch(event_name, payload)

    async def emit_spawned(self) -> None:
        if self.background and has_target():
            self.stream_context = contextvars.copy_context()
        self.card_shown = True
        await self.emit(CUSTOM_EVENT_WORKER_SPAWNED, steps.spawned_fields(self))

    async def close_worktree(self) -> dict[str, Any] | None:
        if self.worktree is not None and self.worktree_summary is None:
            self.worktree_summary = await delegate_worktree.close_worktree(self.worktree, self.task)
        return self.worktree_summary

    def release_direct(self) -> None:
        if self.direct:
            self.direct = False
            delegate_worktree.release_direct(self.parent_thread_id)

    def release_background_slot(self) -> None:
        """没开成：还回预留的后台名额。可重复调用，只还这个 run 自己的。"""
        if self.background_reserved:
            self.background_reserved = False
            admission.release_background(self.parent_thread_id, self.worker_id)

    def adopt_background_slot(self) -> None:
        """已登记进后台（按 running 计数）：预留转正，不再重复计入。"""
        if self.background_reserved:
            self.background_reserved = False
            admission.adopt_background(self.parent_thread_id, self.worker_id)

    async def _emit_state(self, phase: str, fields: dict[str, Any]) -> None:
        await self.emit(CUSTOM_EVENT_WORKER_STATE, {"worker_id": self.worker_id, "phase": phase, **fields})

    async def run(self) -> tuple[str, str]:
        lifecycle.begin(self)
        # direct 与只读子代理在宿主的运行占用表里登记（方案 §2.4.7）；沙箱里的由宿主取槽时登记。
        # 登记途中被取消时宿主可能已经记下，所以只要尝试过就注销（宿主注销幂等）。
        registers = not self.isolated
        try:
            if registers:
                await delegate_branch.register_activity(self.worker_id, self.parent_thread_id)
            try:
                if self.queued is not None:
                    queued, self.queued = self.queued, None
                    self.worktree = await delegate_worktree.take_queued_slot(
                        self.parent_thread_id, self.worker_id, queued, self._emit_state
                    )
                text, status = await self._finish_success(await self._run_graph())
            except Exception as error:
                text, status = await self._finish_failure(error)
            note = inbox.leftover_note(self.unseen_steers)
            return (f"{text}\n\n{note}" if note else text), status
        except asyncio.CancelledError:
            # 整轮取消 / 后台 job 被取消不进 except Exception：照用户中止收尾（归还实例锁、
            # 丢弃或保留报告、续跑的一轮退回上一轮），再把取消往上抛。
            await asyncio.shield(self._settle_cancelled())
            raise
        finally:
            lifecycle.end(self)
            kept = lifecycle.settle(self)
            await self.close_worktree()
            self.release_direct()
            if registers:
                await asyncio.shield(delegate_branch.unregister_activity(self.worker_id))
            # 可续聊的只读实例没有留下来（首轮失败等）：它的浏览器 scope 不会再被复用。
            if self.resumable and not kept and self.spec.capability != dc.SUBAGENT_CAPABILITY_OPERABLE:
                await _discard_browser_scope(self.instance_thread_id)

    async def _settle_cancelled(self) -> None:
        try:
            await self._finish_failure(SubagentCancelled())
        except Exception:
            logger.exception("Subagent %s cleanup after cancel failed", self.name)

    async def _run_graph(self) -> dict[str, Any]:
        from app.agent.graph import build_agent_graph

        with (
            isolated_llm_child_context(
                kind=delegate_fork.FORK_CONVERSATION_KIND if self.fork_run else dc.SUBAGENT_CONVERSATION_KIND,
                worker_id=child_worker_id(self),
                purpose=REQUEST_PURPOSE_SUBAGENT,
            ) as conversation_namespace,
            delegate_fork.fork_scope(self.fork_run, conversation_namespace),
        ):
            # 只记录不可逆短摘要与 attempt 序号，不落父会话 ID、任务正文。
            logger.info(
                "Subagent call started: namespace_trace=%s attempt=1",
                digest(conversation_namespace),
            )
            initial_state = await steps.initial_state(self, conversation_namespace)
            sub_graph = build_agent_graph(
                self.engine,
                lifecycle.tools_for(self, self.sub_tools),
                skill_registry=self.skill_registry,
                system_prompt_override=self.sub_prompt,
                # 子代理专属 prompt 管线(PIPELINE_SUBAGENT):独立身份 +
                # 只读规则面;None 回落 agent 管线(向后兼容自定义 spec)。
                pipeline_override=self.spec.pipeline,
            )
            sub_config = graph_config(self, conversation_namespace)
            forward_subtree = bg_launch.subtree_forwarder(
                self.emit,
                {"worker_id": self.worker_id, "instance_thread_id": self.instance_thread_id, "role": dc.ROLE_SUBAGENT},
                sub_config["metadata"],
            )
            # 子代理必须用自己的浏览器会话：researcher 可并发（见
            # mode_policy.PARALLEL_SAFE_TOOLS），共用一个会话会互相导航掉对方的
            # 标签、`reset_tabs` 会让别人的 tab_id 集体失效。`instance_thread_id`
            # 本身就是天然的隔离键（researcher 每次 run 唯一）。
            with (
                browser_scope_override(self.instance_thread_id),
                fs_scope_override(self.worktree.scope_id) if self.worktree else nullcontext(),
            ):
                try:
                    # 子图放进独立 task，用户可单独中止它而不取消主图（见 delegate_cancel）。
                    run_task = asyncio.create_task(
                        consume_subagent_events(
                            sub_graph,
                            initial_state,
                            sub_config,
                            worker_id=self.worker_id,
                            emit=self.emit,
                            **({"on_custom": forward_subtree} if self.background else {}),
                            **delegate_fork.stream_hooks(self.fork_run),
                        )
                    )
                    return await await_subagent_task(self.parent_thread_id, self.worker_id, run_task)
                finally:
                    # researcher 的 scope 每次 run 唯一，留着就是一个再也不会被复用
                    # 的进程 + profile 目录。operator 与可续聊的实例是跨轮次持久的，交给
                    # 空闲回收，别把它的页面状态在两轮之间抹掉。
                    if self.spec.capability != dc.SUBAGENT_CAPABILITY_OPERABLE and not self.resumable:
                        await _discard_browser_scope(self.instance_thread_id)

    async def _finish_success(self, result: dict[str, Any]) -> tuple[str, str]:
        # 先注销收件箱：此后到的插话返回 not_running，已排队没看到的如实附在结果里。
        self.unseen_steers += lifecycle.end(self)
        self.final_state = lifecycle.keepable_state(result)
        messages = result.get("messages") or []
        final_answer = final_subagent_answer(messages)
        document = await delivery.finish_run(self, messages, final_answer)
        await self.close_worktree()
        committed = await steps.commit_instance(self, result, final_answer)
        await self.emit(
            dc.SUBAGENT_EVENT_WORKER_DONE,
            {
                "worker_id": self.worker_id,
                "title": self.display_title,
                **delivery.done_fields(document, final_answer, dc.SUBAGENT_DONE_ANSWER_CHARS),
                "success": True,
                "agent_name": self.name,
                "model_key": self.sub_model,
                "iterations": result.get("iteration", 0),
                "revision": committed.get("revision"),
                "worktree": self.worktree_summary,
            },
        )
        record_subagent_run(
            thread_id=current_thread_id.get() or "",
            worker_id=self.worker_id,
            agent_name=self.name,
            iterations=result.get("iteration", 0),
            success=True,
        )
        parked = await lifecycle.park(
            self, str((document or {}).get("summary") or final_answer), str((document or {}).get("report_path") or "")
        )
        return steps.success_result(self, document, committed, final_answer, parked)

    async def _finish_failure(self, error: Exception) -> tuple[str, str]:
        cancelled = isinstance(error, SubagentCancelled)
        error_type = type(error).__name__
        (logger.info if cancelled else logger.exception)("Subagent %s ended: %s", self.name, error_type)
        self.unseen_steers += lifecycle.end(self)
        partial_report = delivery.abandon_report(
            self.parent_thread_id, self.report_key, keep=lifecycle.can_restore(self)
        )
        await self.close_worktree()
        await steps.release_instance(self)
        await self.emit(
            dc.SUBAGENT_EVENT_WORKER_DONE,
            {
                "worker_id": self.worker_id,
                "title": self.display_title,
                "answer": "" if cancelled else str(error),
                "success": False,
                "cancelled": cancelled,
                "agent_name": self.name,
                "model_key": self.sub_model,
                # 可定位错误类型(E2:不裸吞异常,前端/审计可按类型分流)。
                "error_type": error_type,
                "worktree": self.worktree_summary,
            },
        )
        record_subagent_run(
            thread_id=current_thread_id.get() or "",
            worker_id=self.worker_id,
            agent_name=self.name,
            success=False,
            error_type=error_type,
            error_text=str(error),
        )
        # 续跑的一轮失败：实例退回上一轮交付时的记忆与报告，仍可继续聊。
        await lifecycle.restore(self)
        return steps.failure_result(self, error, cancelled, partial_report)
