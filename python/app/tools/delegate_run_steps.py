"""子代理 run 的几个独立步骤：拼派发事件、组装子图初始状态、operator 实例落库 / 归还、拼交付结果。

``delegate_run.SubagentRun`` 调这里；外发事件、审计记录与子图运行留在 ``delegate_run``
（测试按那里的名字替换）。run 以鸭子类型传入，本模块不导入 ``delegate_run``。
"""

from __future__ import annotations

import json
import logging
from typing import Any

from app.agent.subagent_runtime import delivery, lifecycle
from app.tools import delegate_background as bg
from app.tools import delegate_constants as dc
from app.tools.delegate_cancel import SUBAGENT_CANCELLED_MESSAGE
from app.tools.delegate_contracts import _build_subagent_initial_state
from app.tools.delegate_definition import subagent_task_message
from app.tools.delegate_overrides import effective_tier, tier_effort_slots
from app.tools.delegate_thinking import subagent_thinking

logger = logging.getLogger(__name__)


def spawned_fields(run: Any) -> dict[str, Any]:
    """``worker_spawned`` 事件的字段：卡片标题、任务、模型与档位、沙箱分支和对话开关。"""
    return {
        "worker_id": run.worker_id,
        "title": run.display_title,
        "task": run.task,
        "agent_name": run.name,
        "model_key": run.sub_model,
        "tier": effective_tier(run.spec, run.fork_run is not None) or None,
        "context_fork": run.fork_run is not None,
        "isolated": run.isolated,
        "worktree_branch": run.worktree.branch if run.worktree else None,
        "branch": run.branch or None,
        "steerable": run.steerable,
        "dialog": run.dialog,
        "interactive": run.interactive,
        "source": run.source,
    }


async def initial_state(run: Any, conversation_namespace: str) -> dict[str, Any]:
    restored_state = {} if run.fork_run else run.restored_state
    forked = run.fork_run is not None
    # 带记忆的沿用父请求（模型与参数都要与父请求一致才命中缓存），不套槽位档位。
    effort_slots = () if forked else tier_effort_slots(run.spec.tier)
    thinking = await subagent_thinking(run.meta, run.sub_model, effort_slots, forked=forked)
    # 带记忆的子代理沿用父请求的消息格式（任务在下面由 fork_run 重写），不分段。
    task_message, definition_state = (
        (run.task, {})
        if run.fork_run
        else await subagent_task_message(run.task, restored_state, run.worktree, source=run.source)
    )
    state = _build_subagent_initial_state(
        restored_state=restored_state,
        task=task_message,
        spec_skills=run.spec.skills,
        capability=run.spec.capability,
        active_skills=run.meta.get("active_skills", []),
        max_iterations=run.meta.get("max_iterations", 0),
        model_config=run.meta.get("model_config", {}),
        sub_model=run.sub_model,
        effort_slots=effort_slots,
        thinking=thinking,
        sub_supports_vision=run.sub_supports_vision,
        worker_id=run.worker_id,
        instance_thread_id=run.instance_thread_id,
        instance_label=run.instance_id,
        parent_thread_id=run.parent_thread_id,
        project_snapshot=run.project_snapshot,
        project_fingerprint=run.project_fingerprint,
        parent_metadata=run.meta,
        definition_state=definition_state,
        cache_namespace=conversation_namespace,
    )
    if run.fork_run:
        state = run.fork_run.initial_state(state, run.model_task)
    return state


async def commit_instance(run: Any, result: dict[str, Any], final_answer: str) -> dict[str, Any]:
    """operator 交付后把实例记忆写回宿主；不用实例时返回空。"""
    if not run.uses_instance:
        return {}
    return await run.store.commit(
        parent_thread_id=run.parent_thread_id,
        instance_id=run.instance_id,
        run_id=run.worker_id,
        expected_revision=int(run.acquired.get("revision", 0)),
        # 带记忆的一轮跑在主对话上下文里：实例自己的记忆与模型原样保留，只借用它的串行锁。
        state=run.restored_state if run.fork_run else result,
        routing={
            "display_name": run.instance_id,
            "last_task": run.task[: dc.SUBAGENT_INSTANCE_LAST_TASK_CHARS],
            "continuation_summary": final_answer[: dc.SUBAGENT_INSTANCE_SUMMARY_CHARS],
            "status": "idle",
        },
        model_key=(str(run.acquired.get("model_key") or run.sub_model) if run.fork_run else run.sub_model),
        rules_fingerprint=run.project_fingerprint,
    )


async def release_instance(run: Any) -> None:
    """失败或中止时归还 operator 实例锁；归还失败只记日志，锁等租约过期。"""
    if not (run.uses_instance and run.acquired):
        return
    try:
        await run.store.release(
            parent_thread_id=run.parent_thread_id, instance_id=run.instance_id, run_id=run.worker_id
        )
    except Exception:
        logger.exception("Failed to release operator instance")


def success_result(
    run: Any, document: dict[str, Any] | None, committed: dict[str, Any], final_answer: str, parked: bool
) -> tuple[str, str]:
    base: dict[str, Any] = {"ok": True, "action": dc.SUBAGENT_ACTION_RUN, "name": run.name}
    if parked:
        base.update(worker_id=run.worker_id, resumable=True, dialog=run.dialog, interactive=run.interactive)
    if run.worktree is not None:
        payload = {**base, "isolated": True, "worktree": run.worktree_summary, "answer": final_answer}
        return json.dumps(payload, ensure_ascii=False), bg.STATUS_DONE
    if document is not None:
        return delivery.document_result(base, document), bg.STATUS_DONE
    if run.uses_instance:
        payload = {
            **base,
            "instance_id": run.instance_id,
            "instance_thread_id": run.instance_thread_id,
            "reused": int(run.acquired.get("revision", 0)) > 0,
            "revision": committed.get("revision"),
            "status": committed.get("status", "idle"),
            "answer": final_answer,
        }
        # 宿主这次才新建的实例（记忆为空）：提醒主 Agent 别以为续上了别的对话里的同名实例。
        if run.acquired.get(dc.SUBAGENT_INSTANCE_CREATED_FIELD) is True and not run.fork_run:
            payload[dc.SUBAGENT_NEW_INSTANCE_NOTE_FIELD] = dc.SUBAGENT_NEW_INSTANCE_NOTE.format(
                instance_id=run.instance_id
            )
        return json.dumps(payload, ensure_ascii=False), bg.STATUS_DONE
    text = f"{final_answer}\n\n{lifecycle.resume_hint(run)}" if parked and run.dialog else final_answer
    return text, bg.STATUS_DONE


def failure_result(run: Any, error: Exception, cancelled: bool, partial_report: dict[str, Any]) -> tuple[str, str]:
    # 中途结束的改动也已提交到工作树分支：如实告诉主 Agent，由它决定要不要合并。
    extra: dict[str, Any] = {"worktree": run.worktree_summary} if run.worktree_summary else {}
    extra.update(partial_report)
    if cancelled:
        payload = {"cancelled": True, "message": SUBAGENT_CANCELLED_MESSAGE, **extra}
        return json.dumps(payload, ensure_ascii=False), bg.STATUS_CANCELLED
    payload = {"error": f"Subagent execution failed: {error}", **extra}
    return json.dumps(payload, ensure_ascii=False), bg.STATUS_ERROR
