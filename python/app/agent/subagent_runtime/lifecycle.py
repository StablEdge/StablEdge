"""子代理 run 的对话相关生命周期：登记收件箱、挂 ask_main、交付后保留实例（方案 §2.2–§2.5）。

``delegate_run.SubagentRun`` 在开跑、收尾时调这里；run 以鸭子类型传入（只读下面 ``DialogRun``
列出的字段），本包不导入 ``app.tools.delegate_run``，也不导入 ``app.agent.team``。
"""

from __future__ import annotations

from typing import Any, Protocol

from app.agent.prompts.definition_keys import FROM_USER
from app.agent.subagent_runtime import idle_store, registry, user_dialog
from app.agent.subagent_runtime.constants import PHASE_IDLE
from app.agent.subagent_runtime.registry import EmitState, IdleInstance, LiveRun, Steer
from app.agent.subagent_runtime.report_tool import restore_report
from app.primitives.tools import BaseTool


class DialogRun(Protocol):
    parent_thread_id: str
    worker_id: str
    instance_thread_id: str
    name: str
    display_title: str
    background: bool
    steerable: bool
    dialog: bool
    interactive: bool
    resumable: bool
    source: str
    restored_state: dict[str, Any]
    final_state: dict[str, Any]
    report_id: str
    report_key: str
    report_snapshot: Any

    async def _emit_state(self, phase: str, fields: dict[str, Any]) -> None: ...


def tools_for(run: DialogRun, tools: list[BaseTool]) -> list[BaseTool]:
    """``dialog`` 且后台运行时挂 ``ask_main``；``wait=true`` 时主 Agent 没法回答，不挂。

    用户在标签页里续聊的一轮也不挂：这一轮不唤醒主 Agent，问题该由用户在对话里直接回答。
    """
    if not (run.dialog and run.background) or run.source == FROM_USER:
        return tools
    from app.agent.subagent_runtime.ask import ask_main

    return [*tools, ask_main]


def begin(run: DialogRun) -> None:
    emit: EmitState = run._emit_state
    registry.open_run(
        LiveRun(
            parent_thread_id=run.parent_thread_id,
            worker_id=run.worker_id,
            instance_thread_id=run.instance_thread_id,
            name=run.name,
            title=run.display_title,
            steerable=run.steerable,
            dialog=run.dialog,
            emit_state=emit,
        )
    )


def end(run: DialogRun) -> list[Steer]:
    """注销运行中登记，返回没来得及送达的插话。可续跑的实例转入预留，直到 ``settle``。"""
    live = registry.close_run(run.parent_thread_id, run.worker_id, reserve=run.resumable)
    return live.steers if live is not None else []


def settle(run: DialogRun) -> bool:
    """run 彻底收尾（在 ``park`` / ``restore`` 之后）：解除预留，返回实例是否留作续跑。"""
    return registry.settle(run.parent_thread_id, run.instance_thread_id)


def can_restore(run: DialogRun) -> bool:
    """续跑的一轮（有上一轮的报告与记忆）失败时能退回上一轮；首轮失败不保留。"""
    return bool(run.resumable and run.report_id and run.restored_state)


def resume_hint(run: DialogRun) -> str:
    """纯文本交付末尾的续聊提示（JSON 交付改用 ``worker_id`` / ``resumable`` 字段）。"""
    return (
        f"(worker_id: {run.worker_id}; to follow up, use "
        f'subagent_tool(action="message", worker_id="{run.worker_id}", message=...))'
    )


def keepable_state(result: dict[str, Any]) -> dict[str, Any]:
    """子图结果里续跑要用的记忆：与 operator 实例落库同一套键，运行期的临时键不带过去。"""
    from app.agent.subagent_store import decode_checkpoint, encode_checkpoint

    return decode_checkpoint(encode_checkpoint(result))


async def restore(run: DialogRun) -> bool:
    """续跑的一轮失败或被中止：实例退回上一轮交付时的记忆与报告重新挂起。首轮失败不保留。"""
    if not can_restore(run):
        return False
    await restore_report(run.parent_thread_id, run.report_key, run.report_snapshot)
    run.final_state = run.restored_state
    return await _park(run)


async def park(run: DialogRun, answer: str, report_path: str = "") -> bool:
    """交付成功后保留可续用的实例并外发 ``phase=idle``；用户续聊的一轮同时记下同步提示。"""
    if run.source == FROM_USER:
        user_dialog.record(
            run.parent_thread_id,
            run.instance_thread_id,
            name=run.name,
            title=run.display_title,
            worker_id=run.worker_id,
            answer=answer,
            report_path=report_path,
        )
    return await _park(run)


async def _park(run: DialogRun) -> bool:
    if not run.resumable:
        return False
    # 下一轮只用 final_state；上一轮的记忆不再留在模板里占内存。
    run.restored_state = {}
    idle = IdleInstance(
        parent_thread_id=run.parent_thread_id,
        instance_thread_id=run.instance_thread_id,
        worker_id=run.worker_id,
        name=run.name,
        title=run.display_title,
        dialog=run.dialog,
        interactive=run.interactive,
        template=run,
    )
    registry.park(idle)
    # 同时落库，应用重启后还能续聊；写不进去只留内存（见 idle_store）。
    await idle_store.save(idle)
    await run._emit_state(PHASE_IDLE, {"dialog": run.dialog, "interactive": run.interactive})
    return True
