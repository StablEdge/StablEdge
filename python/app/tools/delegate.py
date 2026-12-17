"""subagent_tool — isolated readonly and operable worker delegation.

The main agent calls ``subagent_tool(name, task)`` to delegate work to a named subagent; parallel
researcher calls in one response run concurrently (MAX_PARALLEL_TOOL_CALLS). Each subagent runs in an
isolated graph instance with its own context window; only the final result comes back.

本模块只负责解析 run 请求并准备资源（实例锁、工作树、模型），执行生命周期见 ``delegate_run``，
list / reset 见 ``delegate_admin``，save_report 见 ``delegate_report_save``。
"""

from __future__ import annotations

import asyncio
import contextvars
import json
import logging
import uuid
from typing import Any

from app.agent.services.project_instruction_preflight import project_instruction_child_snapshot
from app.agent.services.unattended_policy import META_UNATTENDED
from app.agent.subagent_store import SubagentStore
from app.agent.subagents import SUBAGENT_RESEARCHER, SubAgentRegistry, SubAgentSpec
from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool, StructuredTool
from app.runtime.context import (
    current_project_instructions,
    current_stream_id,
    current_thread_id,
)
from app.runtime.detached_context import detached_context
from app.tools import delegate_admin, delegate_branch, delegate_dialog, delegate_fork, delegate_queue
from app.tools import delegate_admission as admission
from app.tools import delegate_background as bg
from app.tools import delegate_background_launch as bg_launch
from app.tools import delegate_idle_restore as idle_restore
from app.tools import delegate_overrides as ov
from app.tools import delegate_report_save as report_save
from app.tools import delegate_sandbox_open as sandbox_open
from app.tools.delegate_admin import subagent_error
from app.tools.delegate_cancel import SUBAGENT_CANCELLED_MESSAGE
from app.tools.delegate_constants import (
    SUBAGENT_ACTION_LIST,
    SUBAGENT_ACTION_MESSAGE,
    SUBAGENT_ACTION_REPLY,
    SUBAGENT_ACTION_RESET,
    SUBAGENT_ACTION_RUN,
    SUBAGENT_ACTION_SAVE_REPORT,
    SUBAGENT_ACTION_STEER,
    SUBAGENT_BRANCH_ACTIONS,
    SUBAGENT_CAPABILITY_OPERABLE,
    SUBAGENT_STRATEGY_MERGE,
    SUBAGENT_TOOL_NAME,
    SUBAGENT_WAITING_FOR_BACKGROUND,
    SUBAGENT_WAITING_FOR_DIRECT,
    SUBAGENT_WORKSPACE_DIRECT,
)
from app.tools.delegate_contracts import (
    SUBAGENT_THREAD_PREFIX as SUBAGENT_THREAD_PREFIX,
)
from app.tools.delegate_contracts import (
    _instance_thread_id,
    _subagent_tool_description,
    _SubagentInput,
    subagent_display_title,
)
from app.tools.delegate_run import SubagentRun
from app.tools.delegate_support import _resolve_subagent_vision as _resolve_subagent_vision

logger = logging.getLogger(__name__)
ERR_WORKSPACE_OPERABLE_ONLY = "workspace_operable_only"


def _dialog_traits(spec: SubAgentSpec, meta: dict[str, Any], *, forked: bool) -> dict[str, bool]:
    """本次 run 的插话 / 主子对话 / 用户对话开关（方案 §2.2–§2.5）。

    无人值守时没有人在子代理标签页里说话；带记忆的 run 借用主对话上下文，留不下可续跑的实例。
    沙箱里的 run 交付后分支槽位转为 held，续跑时派回原槽位（``delegate_dialog.message``）。
    """
    interactive = spec.interactive and not meta.get(META_UNATTENDED)
    resumable = (spec.dialog or interactive) and not forked
    return {
        "steerable": spec.steerable,
        "dialog": spec.dialog and resumable,
        "interactive": interactive and resumable,
        "resumable": resumable,
    }


def create_subagent_tool(
    engine: Any,
    subagent_registry: SubAgentRegistry,
    base_tools: list[BaseTool],
    skill_registry: Any,
) -> BaseTool:
    tool_description = _subagent_tool_description(subagent_registry.build_catalog())
    store = SubagentStore()
    # 应用重启后从库里重建空闲实例时用这些对象（方案 5e）。
    idle_restore.register_provider(
        idle_restore.Provider(engine, skill_registry, store, subagent_registry, list(base_tools))
    )

    async def _run_subagent(
        name: str = SUBAGENT_RESEARCHER,
        task: str = "",
        title: str = "",
        action: str = SUBAGENT_ACTION_RUN,
        instance_id: str | None = None,
        wait: bool = True,
        inherit_context: bool = False,
        isolated: bool = False,
        workspace: str = "",
        branch: str = "",
        repo: str = "",
        issue_id: str = "",
        base: str = "",
        include_uncommitted: bool = False,
        strategy: str = SUBAGENT_STRATEGY_MERGE,
        commit: bool = False,
        target_branch_override: bool = False,
        worker_id: str = "",
        message: str = "",
        question_id: str = "",
        hold: bool = False,
        deliver: str = "",
        steerable: bool | None = None,
        dialog: bool | None = None,
        interactive: bool | None = None,
        tier: str = "",
        config: RunnableConfig = None,  # type: ignore[assignment]
    ) -> str:
        config = config or {}
        parent_thread_id = current_thread_id.get() or ""
        overrides = ov.RunOverrides(deliver, steerable, interactive, dialog, tier)
        if action != SUBAGENT_ACTION_RUN and (failure := ov.reject_outside_run(overrides, action)):
            return failure
        spec = subagent_registry.get(name)
        operable = spec is not None and spec.capability == SUBAGENT_CAPABILITY_OPERABLE
        if not parent_thread_id and (action != SUBAGENT_ACTION_RUN or operable):
            return subagent_error("parent_thread_required", "当前主对话 ID 缺失")
        parent_thread_id = parent_thread_id or "detached"
        if action in SUBAGENT_BRANCH_ACTIONS:
            branch_args = {
                "branch": branch,
                "repo": repo,
                "base": base,
                "include_uncommitted": include_uncommitted,
                "strategy": strategy,
                "commit": commit,
                "target_branch_override": target_branch_override,
            }
            return await delegate_branch.handle(action, parent_thread_id, branch_args, config.get("metadata") or {})
        if action == SUBAGENT_ACTION_LIST:
            model_config = (config.get("metadata") or {}).get("model_config")
            catalog = ov.preset_catalog(subagent_registry, model_config)
            return await delegate_admin.list_instances(store, parent_thread_id, catalog=catalog)
        if action == SUBAGENT_ACTION_SAVE_REPORT:
            return await report_save.save_report(parent_thread_id, worker_id, config.get("metadata") or {})
        if action == SUBAGENT_ACTION_STEER:
            return await delegate_dialog.steer(parent_thread_id, worker_id, message)
        if action == SUBAGENT_ACTION_REPLY:
            return await delegate_dialog.reply(parent_thread_id, worker_id, message, question_id, hold=hold)
        if action == SUBAGENT_ACTION_MESSAGE:
            return await delegate_dialog.message(
                parent_thread_id,
                worker_id,
                message,
                wait=wait,
                meta=config.get("metadata") or {},
                config=config,
                spawn_key=bg_launch.stream_key(current_stream_id.get(), parent_thread_id),
            )

        if spec is None:
            available = ", ".join(s.name for s in subagent_registry.list_all())
            return json.dumps(
                {"error": f"Unknown subagent '{name}'. Available: {available}"},
                ensure_ascii=False,
            )

        if (isolated or workspace or branch.strip() or repo.strip()) and not operable:
            return subagent_error(
                ERR_WORKSPACE_OPERABLE_ONLY,
                "workspace / isolated / branch / repo 只适用于可写子代理（operator、builder）",
            )
        # 可写子代理默认在沙箱分支里改（方案 §3）；实例记忆与串行锁只属于 direct。
        sandboxed = operable and workspace != SUBAGENT_WORKSPACE_DIRECT
        uses_instance = operable and not sandboxed
        normalized_instance_id = "" if sandboxed and action == SUBAGENT_ACTION_RUN else (instance_id or "").strip()
        if (uses_instance or action == SUBAGENT_ACTION_RESET) and not normalized_instance_id:
            return subagent_error("instance_id_required", 'reset 或 workspace="direct" 的可写 run 必须提供 instance_id')
        if action == SUBAGENT_ACTION_RESET:
            return await delegate_admin.reset_instance(
                store,
                parent_thread_id=parent_thread_id,
                name=name,
                instance_id=normalized_instance_id,
                instance_thread_id=_instance_thread_id(
                    parent_thread_id, name, normalized_instance_id, "", stable=operable
                ),
            )
        if not task.strip():
            return subagent_error("task_required", "run 操作必须提供非空 task")

        meta = config.get("metadata") or {}
        model_config: dict[str, str] = meta.get("model_config", {})
        preset = spec
        spec = ov.apply_overrides(
            preset, overrides, inherit_context=inherit_context, unattended=bool(meta.get(META_UNATTENDED))
        )
        if isinstance(spec, str):
            return spec
        tool_call_id: str = meta.get("tool_call_id", "")
        worker_id = tool_call_id or f"{name}-{uuid.uuid4().hex}"
        instance_thread_id = _instance_thread_id(
            parent_thread_id, name, normalized_instance_id, worker_id, stable=operable
        )
        # 无人值守下 operator 与主 Agent 同受本轮权限档约束（见 _build_subagent_initial_state），
        # 不需要另设门槛；chat 模式本身就没有写工具，不派生可操作代理。
        if operable and meta.get("chat_mode") == "chat":
            return subagent_error("operator_agent_only", "operator 仅允许在 Agent 会话运行")
        # 带记忆：继承父请求原样续写，模型必须与父请求相同，否则既续不上也命不中缓存。
        fork_run = None
        if inherit_context:
            fork_run = delegate_fork.prepare_fork_run(parent_thread_id, tool_call_id, spec.capability)
            if isinstance(fork_run, str):
                return fork_run

        # 带记忆 > spec.model 钉死的模型 > 档位槽（方案 §2.6，回落见 delegate_overrides）。
        sub_model = fork_run.model_id if fork_run else ov.spec_model(spec, model_config)
        # 子代理模型可能与主模型不同，图片能力按 sub_model 自己的 profile 判定；
        # 子图的 prompt 规则 / 工具面 / 截图自动注入全部沿用这一个闸门。
        sub_supports_vision = await _resolve_subagent_vision(sub_model)
        project_snapshot = project_instruction_child_snapshot(meta, current_project_instructions.get())
        project_fingerprint = str(project_snapshot.get("fingerprint") or "")
        background = not wait and bg_launch.background_allowed(meta, parent_thread_id)
        run = SubagentRun(
            engine=engine,
            skill_registry=skill_registry,
            store=store,
            spec=spec,
            name=name,
            task=task,
            display_title=subagent_display_title(title, task),
            config=config,
            meta=meta,
            worker_id=worker_id,
            parent_thread_id=parent_thread_id,
            instance_id=normalized_instance_id,
            instance_thread_id=instance_thread_id,
            uses_instance=uses_instance,
            background=background,
            spawn_key=bg_launch.stream_key(current_stream_id.get(), parent_thread_id),
            sub_model=sub_model,
            sub_tools=ov.report_tools(spec.tools if spec.tools is not None else base_tools, spec.deliver),
            sub_prompt=spec.system_prompt or None,
            sub_supports_vision=sub_supports_vision,
            project_snapshot=project_snapshot,
            project_fingerprint=project_fingerprint,
            fork_run=fork_run,
            context=detached_context(),
            stream_context=contextvars.copy_context() if background else None,
            **_dialog_traits(spec, meta, forked=fork_run is not None),
        )
        note = ov.tier_note(preset, overrides)
        # 后台名额满时排队（#26 ②）；队列也满了才报原来的 background_limit。直接开的在判定里当场预留名额。
        slot = delegate_queue.background_decision(run) if background else None
        if slot:
            return slot

        async def prepare() -> str | None:
            if uses_instance and (failure := await delegate_dialog.acquire_instance(run, queue=True)):
                return failure
            try:
                # 可写子代理先亮卡片再准备沙箱（非 git 项目要先拍快照），见 delegate_sandbox_open。
                if sandboxed:
                    run.repo = repo.strip()
                    return await sandbox_open.open_with_progress(run, branch.strip(), issue_id.strip())
                if not run.card_shown:
                    await run.emit_spawned()
            except BaseException:
                # 主 Agent 在派发途中被中止：run 还没开始，槽位与直写占用没人收。
                await asyncio.shield(run.close_worktree())
                run.release_direct()
                raise
            return None

        # 排队的后台 run（等后台名额或 direct 名额）先登记、回 status=queued，轮到了才准备资源（#26）。
        direct_waits = uses_instance and not admission.direct_available(parent_thread_id)
        if background and (slot == "" or direct_waits):

            async def start() -> tuple[str, str]:
                if failure := await prepare():
                    # 卡片已由失败的那一步收尾（排队超时 / 中止、实例锁、沙箱准备）。
                    cancelled = failure == SUBAGENT_CANCELLED_MESSAGE
                    return failure, bg.STATUS_CANCELLED if cancelled else bg.STATUS_ERROR
                return await run.run()

            waiting_for = SUBAGENT_WAITING_FOR_BACKGROUND if slot == "" else SUBAGENT_WAITING_FOR_DIRECT
            try:
                queued = delegate_queue.launch_queued(run, start, waiting_for, note=note)
                # 等 direct 名额的排队任务登记时已按 running 占着后台名额：判定时的预留转正，不双计。
                run.adopt_background_slot()
                return queued
            finally:
                # 登记途中同步抛异常时还回预留；已转正的不生效。
                run.release_background_slot()
        try:
            if failure := await prepare():
                return failure
            if background:
                job = bg.BackgroundJob(parent_thread_id, worker_id, name, run.display_title, run.spawn_key)
                notes = "\n".join(filter(None, (bg_launch.queue_note(run.queued), note)))
                launched = bg_launch.launch(job, run.run(), queue_note=notes)
                # launch 同步登记进后台、已按 running 计数：预留转正，结束时由 bg 收尾（_runner）归还。
                run.adopt_background_slot()
                return launched
        finally:
            # prepare 失败、抛异常或被取消（含 TurnCancelled / SubagentCancelled）时还回预留；已转正的不生效。
            run.release_background_slot()
        text, _status = await run.run()
        return f"{text}\n\n{note}" if note else text

    return StructuredTool.from_function(
        coroutine=_run_subagent,
        name=SUBAGENT_TOOL_NAME,
        description=tool_description,
        args_schema=_SubagentInput,
    )
