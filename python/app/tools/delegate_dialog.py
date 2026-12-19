"""子代理对话动作：插话（steer）、回答提问（reply）、在空闲实例上续一轮（message）。

主 Agent 经 ``subagent_tool`` 调这里（``source=main``），用户在子代理标签页里说话经
``/workers/steer`` 与 ``/workers/message`` 路由调这里（``source=user``）。三者共用同一套校验与错误码
（方案 §2.2、§2.3、§2.5），结果都是给调用方看的 JSON 字符串。

续跑不重新准备资源：以实例上一轮交付时留下的 ``SubagentRun`` 为模板复制一份，换上新的 worker、
任务与来源，带着上一轮的记忆接着跑；用户续聊的一轮在派发时的请求上下文里后台运行，做完不唤醒主 Agent。
"""

from __future__ import annotations

import asyncio
import dataclasses
import json
import logging
import time
import uuid
from typing import Any

from app.agent.prompts.definition_keys import FROM_MAIN, FROM_USER
from app.agent.services.project_instruction_preflight import project_instruction_child_snapshot
from app.agent.subagent_runtime import ask, idle_store, inbox, registry
from app.agent.subagent_runtime import constants as sc
from app.agent.subagent_runtime.report_tool import report_draft
from app.agent.subagent_store import restore_instance_state
from app.config import model_assignments
from app.runtime.context import current_project_instructions
from app.tools import delegate_admission as admission
from app.tools import delegate_background as bg
from app.tools import delegate_background_launch as bg_launch
from app.tools import delegate_constants as dc
from app.tools import delegate_queue, delegate_worktree
from app.tools.delegate_admin import subagent_error
from app.tools.delegate_contracts import subagent_display_title, subagent_followup_title
from app.tools.delegate_lease import acquire_with_retry
from app.tools.delegate_overrides import tier_model_or
from app.tools.delegate_run import SubagentRun
from app.tools.delegate_support import _resolve_subagent_vision

logger = logging.getLogger(__name__)

_ERROR_MESSAGES = {
    sc.ERR_WORKER_REQUIRED: "steer / message / reply 必须提供 worker_id",
    sc.ERR_MESSAGE_REQUIRED: "message 不能为空",
    sc.ERR_MESSAGE_TOO_LONG: f"message 超过 {sc.SUBAGENT_MESSAGE_MAX_CHARS} 字符上限，请精简后再发",
    sc.ERR_NOT_RUNNING: "子代理已不在运行：已交付的可用 message 追问一轮",
    sc.ERR_NOT_STEERABLE: "这个子代理不接受运行中插话；需要改要求时中止后重派",
    sc.ERR_NOT_WAITING: "子代理没有在等这个回答（不在运行、不支持主子对话，或问题已被回答）",
    sc.ERR_NOT_IDLE: "子代理还在运行：运行中补充要求用 steer",
    sc.ERR_DIALOG_DISABLED: "这个子代理不支持追问（dialog=false）；需要时重新派发",
    sc.ERR_NOT_INTERACTIVE: "这个子代理不支持用户直接对话",
    sc.ERR_INSTANCE_UNAVAILABLE: dc.SUBAGENT_INSTANCE_UNAVAILABLE_MESSAGE,
}


def dialog_error(code: str) -> str:
    return subagent_error(code, _ERROR_MESSAGES.get(code, code))


def _ok(action: str, worker_id: str, outcome: str, **extra: Any) -> str:
    payload = {"ok": True, "action": action, "worker_id": worker_id.strip(), "outcome": outcome, **extra}
    return json.dumps(payload, ensure_ascii=False)


def _precheck(worker_id: str, text: str) -> str | None:
    if not worker_id.strip():
        return sc.ERR_WORKER_REQUIRED
    return inbox.message_error(text)


async def steer(parent_thread_id: str, worker_id: str, text: str, source: str = FROM_MAIN) -> str:
    if code := _precheck(worker_id, text):
        return dialog_error(code)
    outcome = await inbox.post_steer(parent_thread_id, worker_id.strip(), text, source)
    if outcome != sc.OUTCOME_DELIVERED:
        return dialog_error(outcome)
    return _ok(dc.SUBAGENT_ACTION_STEER, worker_id, outcome)


HOLD_HINT = "已延长等待到 {deadline}（本机时间）。现在用 ask_user 问用户，拿到回答后用 reply 的 message 转告子代理。"


async def reply(parent_thread_id: str, worker_id: str, text: str, question_id: str = "", *, hold: bool = False) -> str:
    if hold:
        if not worker_id.strip():
            return dialog_error(sc.ERR_WORKER_REQUIRED)
        outcome, deadline = ask.hold(parent_thread_id, worker_id.strip(), question_id.strip())
        if outcome != sc.OUTCOME_HELD:
            return dialog_error(outcome)
        until = time.strftime("%H:%M:%S", time.localtime(deadline))
        return _ok(dc.SUBAGENT_ACTION_REPLY, worker_id, outcome, next=HOLD_HINT.format(deadline=until))
    if code := _precheck(worker_id, text):
        return dialog_error(code)
    outcome = await ask.reply(parent_thread_id, worker_id.strip(), text, question_id.strip())
    if outcome not in (sc.OUTCOME_ANSWERED, sc.OUTCOME_ANSWER_AS_STEER):
        return dialog_error(outcome)
    return _ok(dc.SUBAGENT_ACTION_REPLY, worker_id, outcome)


def _idle_error(parent_thread_id: str, key: str, source: str) -> str | None:
    # 预留：另一路续聊已取走实例还没开跑，或刚交付还没挂回——都算「还在运行」。
    if registry.resolve_live(parent_thread_id, key) is not None or registry.reserved(parent_thread_id, key):
        return sc.ERR_NOT_IDLE
    idle = registry.find_idle(parent_thread_id, key)
    if idle is None:
        return sc.ERR_INSTANCE_UNAVAILABLE
    if source == FROM_USER and not idle.interactive:
        return sc.ERR_NOT_INTERACTIVE
    if source != FROM_USER and not idle.dialog:
        return sc.ERR_DIALOG_DISABLED
    return None


async def acquire_instance(run: SubagentRun, *, queue: bool = False) -> str | None:
    """非隔离 operator 开跑前占直写名额、拿实例锁并恢复记忆；失败时返回给主 Agent 的错误。

    ``queue`` 且是后台 run 时，直写名额被占就排队等前一个结束（#26 ①），等满上限仍报原来的 ``direct_busy``；
    同步 run 不排队，马上报 ``direct_busy``，不在工具调用里阻塞主轮次。
    实例租约遇到宿主 5xx 或「租约被占用」的 409 时退避重试（#26 ④）。
    """
    busy = delegate_worktree.claim_direct(run.parent_thread_id)
    if busy and not (queue and run.background):
        return busy
    if busy and (failure := await delegate_queue.wait_direct(run)):
        return failure
    # 排队取到名额时 wait_direct 已同步设过；直接占到时在这里设，中间没有 await。
    run.direct = True
    try:
        run.acquired = await acquire_with_retry(
            lambda: run.store.acquire(
                parent_thread_id=run.parent_thread_id,
                instance_id=run.instance_id,
                agent_name=run.name,
                capability=run.spec.capability,
                child_thread_id=run.instance_thread_id,
                run_id=run.worker_id,
                model_key=run.sub_model,
                rules_fingerprint=run.project_fingerprint,
            )
        )
        run.restored_state = restore_instance_state(run.acquired)
    except Exception as error:
        logger.warning("Operator instance acquire failed: %s", error)
        run.release_direct()
        failure = subagent_error(sc.ERR_INSTANCE_BUSY, str(error))
        if run.card_shown:
            # 排队时已经亮了卡片，开跑前失败要把它收尾。
            await delegate_queue.close_card(run, failure, cancelled=False, error_type=type(error).__name__)
        return failure
    except BaseException:
        # 取租约途中整轮被取消：名额已占，调用方的清理不覆盖这一步。
        run.release_direct()
        raise
    return None


async def _abort_continuation(run: SubagentRun, idle: registry.IdleInstance) -> None:
    """续跑开跑前失败或被取消：归还沙箱槽位（分支留着）、直写名额与实例锁，把原实例挂回空闲。"""
    try:
        await run.close_worktree()
    except Exception:
        logger.exception("Failed to release sandbox slot after aborted resume")
    run.release_direct()
    if run.uses_instance and run.acquired:
        try:
            await run.store.release(
                parent_thread_id=run.parent_thread_id, instance_id=run.instance_id, run_id=run.worker_id
            )
        except Exception:
            logger.exception("Failed to release operator instance after aborted resume")
    registry.park(idle)


def _slot_model(meta: dict[str, Any], from_user: bool, fallback: str, tier: str) -> str:
    """首次 run 的档位在当前设置下的模型；取不到（没设、请求里没带模型配置）就沿用上一轮。

    用户续聊没有请求，读设置页当前的指派（里面没有主模型，回落到主模型的档位就沿用上一轮）。
    """
    model_config = model_assignments.get_snapshot() if from_user else meta.get("model_config")
    if not model_config:
        return fallback
    return tier_model_or(model_config, tier, fallback)


async def _fresh_fields(template: SubagentRun, text: str, meta: dict[str, Any], from_user: bool) -> dict[str, Any]:
    """续跑时按当前设置重新取的字段：标题（沿用原标题加「· 追问」）、报告快照、子代理模型、项目规则。

    主 Agent 的追问带着新请求的 metadata，模型槽与项目规则快照都从这里取；用户续聊没有请求，
    模型取设置页当前的 subagent 槽（没设就沿用上一轮），项目规则沿用快照——子代理写文件前的
    规则 preflight 会发现规则已变并先刷新。``spec.model`` 钉死的模型不动。
    """
    fields: dict[str, Any] = {
        "display_title": subagent_followup_title(template.display_title, text),
        "report_snapshot": report_draft(template.parent_thread_id, template.report_key),
    }
    model = template.spec.model or _slot_model(meta, from_user, template.sub_model, template.spec.tier)
    if model != template.sub_model:
        fields.update(sub_model=model, sub_supports_vision=await _resolve_subagent_vision(model))
    if not from_user:
        snapshot = project_instruction_child_snapshot(meta, current_project_instructions.get())
        fields.update(project_snapshot=snapshot, project_fingerprint=str(snapshot.get("fingerprint") or ""))
    return fields


def _continuation(template: SubagentRun, text: str, source: str, worker_id: str, **overrides: Any) -> SubagentRun:
    return dataclasses.replace(
        template,
        worker_id=worker_id,
        task=text,
        source=source,
        report_id=template.report_key,
        # 追问是新的一轮：迭代预算从 0 开始（operator 的 acquire 会用宿主里的实例记忆覆盖，沿用原有累计）。
        restored_state={**template.final_state, "iteration": 0},
        final_state={},
        acquired={},
        unseen_steers=[],
        worktree_summary=None,
        direct=False,
        card_shown=False,
        turn_cancel=None,
        # 可续跑的不含 fork（_dialog_traits）。沙箱里的保留 isolated / branch，开跑前重新取原分支的槽位。
        worktree=None,
        queued=None,
        fork_run=None,
        **overrides,
    )


async def _reopen_sandbox(run: SubagentRun) -> str | None:
    """沙箱里的实例续跑：取回原分支（held 的槽位直接派回）；池满则排队。失败返回错误 JSON。"""
    opened = await delegate_worktree.open_worktree(run.parent_thread_id, run.branch, run.repo)
    if isinstance(opened, str):
        return opened
    if isinstance(opened, delegate_worktree.SandboxQueued):
        run.queued = opened
    else:
        run.worktree = opened
    return None


async def message(
    parent_thread_id: str,
    key: str,
    text: str,
    *,
    source: str = FROM_MAIN,
    wait: bool = False,
    meta: dict[str, Any] | None = None,
    config: Any = None,
    spawn_key: str = "",
) -> str:
    """在空闲实例上续一轮。主 Agent 的追问跟随 ``wait``；用户续聊总在后台跑、做完不唤醒主 Agent。"""
    if code := _precheck(key, text):
        return dialog_error(code)
    # 应用重启后内存里没有的实例先从库里重建（方案 5e）。
    await idle_store.ensure_loaded(parent_thread_id, key.strip())
    if code := _idle_error(parent_thread_id, key.strip(), source):
        return dialog_error(code)
    from_user = source == FROM_USER
    background = from_user or (not wait and bg_launch.background_allowed(meta or {}, parent_thread_id))
    if background and (limit_error := bg_launch.background_limit_error(parent_thread_id)):
        return limit_error
    idle = registry.take_idle(parent_thread_id, key.strip())
    if idle is None:
        return dialog_error(sc.ERR_INSTANCE_UNAVAILABLE)
    template: SubagentRun = idle.template
    tool_call_id = str((meta or {}).get("tool_call_id") or "")
    worker_id = (not from_user and tool_call_id) or f"{template.name}-{uuid.uuid4().hex}"
    if background:
        # 和上面的名额判定之间没有 await：当场预留，准备续跑的 await 期间别人看得到它已占用。
        admission.reserve_background(parent_thread_id, worker_id)
    try:
        return await _resume(idle, template, text, source, worker_id, background, from_user, meta, config, spawn_key)
    finally:
        # 没登记进后台（失败、异常、取消）时还回预留；已登记的在 launch 后已转正，这里不再生效。
        admission.release_background(parent_thread_id, worker_id)


async def _resume(
    idle: registry.IdleInstance,
    template: SubagentRun,
    text: str,
    source: str,
    worker_id: str,
    background: bool,
    from_user: bool,
    meta: dict[str, Any] | None,
    config: Any,
    spawn_key: str,
) -> str:
    parent_thread_id = template.parent_thread_id
    overrides: dict[str, Any] = {"background": background}
    if not from_user:
        overrides.update(config=config or {}, meta=meta or template.meta, spawn_key=spawn_key or template.spawn_key)
    try:
        overrides.update(await _fresh_fields(template, text, meta or {}, from_user))
    except BaseException:
        registry.park(idle)
        raise
    run = _continuation(template, text, source, worker_id, **overrides)
    if run.uses_instance and (failure := await acquire_instance(run)):
        registry.park(idle)
        return failure
    if run.isolated and (failure := await _reopen_sandbox(run)):
        await asyncio.shield(_abort_continuation(run, idle))
        return failure
    launched = "{}"
    try:
        await run.emit_spawned()
        logger.info("subagent resumed worker_id=%s source=%s", worker_id, source)
        if background:
            job = bg.BackgroundJob(
                parent_thread_id, worker_id, run.name, run.display_title, run.spawn_key, silent=from_user
            )
            context = template.context.copy() if from_user and template.context is not None else None
            launched = bg_launch.launch(job, run.run(), context=context)
            admission.adopt_background(parent_thread_id, worker_id)
    except BaseException:
        await asyncio.shield(_abort_continuation(run, idle))
        raise
    if not background:
        answer, _status = await run.run()
        return answer
    return _ok(dc.SUBAGENT_ACTION_MESSAGE, worker_id, sc.OUTCOME_RESUMED, note=json.loads(launched).get("note", ""))
