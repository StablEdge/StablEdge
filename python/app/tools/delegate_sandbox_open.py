"""可写子代理开跑前分配沙箱：建分支（非 git 项目先刷新影子仓库快照）、取槽位。

非 git 项目的快照可能要几十秒，所以先外发 ``worker_spawned`` 让卡片立刻出现（排队派发时已经亮过就不再发），再外发
``worker_state(phase=snapshotting)``；分到槽位后转 ``running``，池满时由 run 里的排队逻辑
接着外发 ``queued``。准备失败时补一条 ``worker_done(success=false)`` 把卡片收尾
（方案 5e「影子快照进度」）。
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from app.agent.constants import WORKER_PHASE_RUNNING
from app.agent.subagent_runtime.constants import PHASE_SNAPSHOTTING
from app.tools import delegate_branch, delegate_worktree
from app.tools.delegate_card import close_card

if TYPE_CHECKING:
    from app.tools.delegate_run import SubagentRun

#: 准备失败时 ``worker_done.error_type``：界面按它显示「沙箱准备失败」。
SANDBOX_PREPARE_FAILED = "SandboxPrepareFailed"


async def _allocate(run: SubagentRun, branch: str, issue_id: str) -> str | None:
    """分到分支槽位；没传 branch 时先建自动分支（``task-…``，为任务派发时 ``issue-…``）。失败返回错误 JSON。"""
    auto = not branch
    if auto:
        created = await delegate_branch.ensure_task_branch(run.parent_thread_id, run.worker_id, run.repo, issue_id)
        if isinstance(created, str):
            return created
        branch = str(created.get("name") or delegate_branch.auto_branch_name(run.worker_id, issue_id))
    run.branch = branch
    opened = await delegate_worktree.open_worktree(run.parent_thread_id, branch, run.repo)
    if isinstance(opened, str):
        if auto:
            await delegate_branch.discard_branch(run.parent_thread_id, branch)
        return opened
    # 池满：照常派发，子代理在 run 里排队等槽位（后台运行时不阻塞主 Agent）。
    if isinstance(opened, delegate_worktree.SandboxQueued):
        run.queued = opened
    else:
        run.worktree = opened
    return None


async def open_with_progress(run: SubagentRun, branch: str, issue_id: str = "") -> str | None:
    """先亮卡片再准备沙箱；成功返回 None（卡片已在 running / 排队），失败返回错误 JSON。

    ``issue_id`` 是主 Agent 为哪个任务派发，自动分支名据此带上任务 id 前缀。"""
    run.isolated = True
    run.branch = branch or delegate_branch.auto_branch_name(run.worker_id, issue_id)
    if not run.card_shown:
        await run.emit_spawned()
    await run._emit_state(PHASE_SNAPSHOTTING, {})
    failure = await _allocate(run, branch, issue_id)
    if failure is not None:
        await close_card(run, failure, cancelled=False, error_type=SANDBOX_PREPARE_FAILED)
        return failure
    if run.worktree is not None:
        await run._emit_state(WORKER_PHASE_RUNNING, {"worktree_branch": run.worktree.branch, "branch": run.branch})
    return None
