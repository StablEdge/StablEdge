"""``subagent_tool(workspace="sandbox")``：可写子代理在宿主沙箱池的槽位里、主 Agent 建的分支上跑。

宿主分配一个复用的 git 工作树槽位、检出分支并签发作用域 id；子图运行期间文件与终端工具带这个 id
（``fs_scope_override``），路径、cwd 与路径守卫的根都落到槽位。结束时宿主把剩余改动提交到分支，
命名分支的槽位转为 held（返工 / 续聊派回原槽位），等主 Agent ``branch_merge`` 或 ``branch_delete``。池满时排队。

同一对话里 ``workspace="direct"`` 的子代理直接写主工作区，同一时间只允许一个（``direct_busy``）。
"""

from __future__ import annotations

import asyncio
import dataclasses
import json
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from app.config import config
from app.security_proxy import RustSecurityProxy

# 直写名额（同一对话只有一个 direct 的可写子代理）与它的排队在 delegate_admission（#26）。
from app.tools.delegate_admission import DIRECT_BUSY as DIRECT_BUSY
from app.tools.delegate_admission import claim_direct as claim_direct
from app.tools.delegate_admission import release_direct as release_direct
from app.tools.delegate_constants import SUBAGENT_INTEGRATION_BRANCH
from app.tools.delegate_host_errors import HOST_ERROR_CODES as HOST_ERROR_CODES
from app.tools.delegate_host_errors import gateway_message as _gateway_message
from app.tools.delegate_host_errors import host_error as host_error
from app.tools.delegate_host_errors import known_error_json

logger = logging.getLogger(__name__)

WORKTREE_UNAVAILABLE = "worktree_unavailable"
WORKTREE_FINISH_FAILED = "worktree_finish_failed"
_STATUS_ACQUIRED = "acquired"
_STATUS_QUEUED = "queued"
_COMMIT_SUBJECT_MAX_CHARS = 72
#: 每次长轮询让宿主最多等这么久（宿主上限 25 秒）。
_QUEUE_POLL_MS = 20_000

#: 取消后在后台归还迟到槽位的任务；留引用防止被回收。
_late_drops: set[asyncio.Future[None]] = set()


@dataclass(frozen=True)
class WorktreeRun:
    scope_id: str
    branch: str
    base: str
    dirty: bool
    fresh: bool = False
    deps_changed: tuple[str, ...] = ()
    #: 主 Agent 建的分支短名（``integration`` = 集成分支）；空 = 一次性分支。
    name: str = ""
    reused: bool = False
    #: 派到有待解决合并的集成分支：宿主已重新发起合并，冲突标记在这些文件里。
    conflict_files: tuple[str, ...] = ()
    merging: str = ""
    #: 按仓库定位时：沙箱对应的仓库目录与对话的执行根目录（后者为空 = 执行根目录就是这个仓库）。
    origin_root: str = ""
    scope_root: str = ""

    def brief(self) -> str:
        """工作树说明：子代理据此知道改动去了哪、哪些事不该做。

        独立 operator 接在任务消息 head 的 scope 末尾（``delegate_definition``）；带记忆分叉写在任务前面。
        """
        lines = [
            f"[Isolated worktree] You work in a separate git worktree on branch {self.branch} (cut from {self.base[:8]}).",
            "Write paths as usual: relative paths and absolute paths in the main workspace both land in this worktree, and it is also the terminal's default directory.",
        ]
        if self.scope_root:
            lines.append(
                f"This worktree maps only to repository {self.origin_root}: relative paths resolve against this repository's root, not the chat's execution root "
                f"{self.scope_root}. Other repositories under the execution root are read-only and file tools cannot write to them; do not change them through the terminal either. "
                "Note it in your report if needed."
            )
        if self.name:
            lines.append(
                "You may git commit on your own to record progress; do not switch branches, merge, rebase or push. "
                "When you finish, the system commits the remaining changes and the main Agent reviews and merges them."
            )
        else:
            lines.append(
                "Do not git commit, switch branches, merge, rebase or push yourself; when you finish, the system commits the changes to this branch and the main Agent merges them."
            )
        if self.reused:
            lines.append(
                "This is the worktree left by the previous round on this branch: earlier commits and installed dependencies are still there."
            )
        if self.conflict_files:
            files = ", ".join(self.conflict_files)
            lines.append(
                f"The system is merging {self.merging or 'another branch'} in; conflicting files: {files}. "
                "Resolve them one by one and remove the conflict markers (<<<<<<< / ======= / >>>>>>>); do not merge --abort. "
                "When you finish, the system commits this merge; any remaining markers count as unresolved."
            )
        if self.dirty:
            lines.append(
                "Uncommitted changes in the main workspace are not in this worktree; if the task depends on them, say so in your report."
            )
        if self.deps_changed:
            changed = ", ".join(self.deps_changed)
            lines.append(f"Dependencies changed ({changed}): reinstall them before building or running tests.")
        elif self.fresh:
            lines.append(
                "This is a new worktree; git-ignored dependency directories (such as node_modules, target, .venv) do not exist yet, so install them when needed."
            )
        return "\n".join(lines)


@dataclass(frozen=True)
class SandboxQueued:
    """池满：排在第 ``position`` 位，拿着 ``ticket`` 继续等。"""

    ticket: str
    position: int
    busy: int
    held: int
    pool_size: int
    #: 排队等的是哪个分支、哪个仓库（长轮询时一并带上）。
    branch: str = ""
    repo: str = ""

    def event_fields(self) -> dict[str, Any]:
        return {"position": self.position, "busy": self.busy, "held": self.held, "pool_size": self.pool_size}


OnQueued = Callable[[SandboxQueued], Awaitable[None]]
EmitState = Callable[[str, dict[str, Any]], Awaitable[None]]


class SandboxUnavailable(RuntimeError):
    """排队期间沙箱变得不可用（宿主报错）：这次 run 按失败收尾。"""


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


def _error(code: str, message: str) -> str:
    return json.dumps({"error": {"code": code, "message": message}}, ensure_ascii=False)


def _unavailable(error: Exception) -> str:
    logger.info("Sandbox unavailable: %s", type(error).__name__)
    if known := known_error_json(error):
        return known
    return _error(
        WORKTREE_UNAVAILABLE,
        f'无法分配沙箱：{_gateway_message(error)}。可改为 workspace="direct" 运行（直接写主工作区、同一时间只能一个）；'
        "若原因是项目还没有启用版本管理，请在回复里告诉用户先在状态栏点击「启用版本管理」。",
    )


def _parse(data: dict[str, Any]) -> WorktreeRun | SandboxQueued:
    if data.get("status") == _STATUS_QUEUED:
        return SandboxQueued(
            ticket=str(data.get("ticket") or ""),
            position=int(data.get("position") or 0),
            busy=int(data.get("busy") or 0),
            held=int(data.get("held") or 0),
            pool_size=int(data.get("pool_size") or 0),
        )
    return WorktreeRun(
        scope_id=str(data.get("scope_id") or ""),
        branch=str(data.get("branch") or ""),
        base=str(data.get("base") or ""),
        dirty=bool(data.get("dirty")),
        fresh=bool(data.get("fresh")),
        deps_changed=tuple(str(item) for item in data.get("deps_changed") or ()),
        reused=bool(data.get("reused")),
        conflict_files=tuple(str(item) for item in data.get("conflict_files") or ()),
        merging=str(data.get("merging") or ""),
        origin_root=str(data.get("origin_root") or ""),
        scope_root=str(data.get("scope_root") or ""),
    )


def _with_branch(outcome: WorktreeRun | SandboxQueued, branch: str, repo: str = "") -> WorktreeRun | SandboxQueued:
    if isinstance(outcome, WorktreeRun):
        return dataclasses.replace(outcome, name=branch)
    return dataclasses.replace(outcome, branch=branch, repo=repo)


async def open_worktree(parent_thread_id: str, branch: str = "", repo: str = "") -> WorktreeRun | SandboxQueued | str:
    """立即分配槽位并检出 ``branch``（``repo``：相对执行根目录的仓库）；池满返回排队票，不可用时返回错误 JSON。"""
    try:
        data = await _proxy().sandbox_acquire(
            thread_id=parent_thread_id, ticket=None, wait_ms=0, branch=branch or None, repo=repo or None
        )
    except Exception as error:
        return _unavailable(error)
    return _with_branch(_parse(data), branch, repo)


async def wait_for_slot(parent_thread_id: str, queued: SandboxQueued, on_queued: OnQueued) -> WorktreeRun | str:
    """拿着票长轮询直到分到槽位；位置变化时回调。被取消时让出排队位置。"""
    position = queued.position
    pending: asyncio.Task[dict[str, Any]] | None = None
    try:
        while True:
            pending = asyncio.ensure_future(
                _proxy().sandbox_acquire(
                    thread_id=parent_thread_id,
                    ticket=queued.ticket,
                    wait_ms=_QUEUE_POLL_MS,
                    branch=queued.branch or None,
                    repo=queued.repo or None,
                )
            )
            try:
                # shield：被取消时这次长轮询照常跑完，宿主若已分出槽位还能归还（见 _drop_late_slot）。
                data = await asyncio.shield(pending)
            except asyncio.CancelledError:
                raise
            except Exception as error:
                pending = None
                await _dequeue(queued.ticket)
                return _unavailable(error)
            pending = None
            outcome = _with_branch(_parse(data), queued.branch, queued.repo)
            if isinstance(outcome, WorktreeRun):
                return outcome
            if outcome.position != position:
                position = outcome.position
                await on_queued(outcome)
    except asyncio.CancelledError:
        await asyncio.shield(_dequeue(queued.ticket))
        if pending is not None:
            _late_drops.add(cleanup := asyncio.ensure_future(_drop_late_slot(pending)))
            cleanup.add_done_callback(_late_drops.discard)
        raise


async def _drop_late_slot(pending: asyncio.Task[dict[str, Any]]) -> None:
    """取消时还在途的长轮询：宿主可能已经把槽位分给了这张票，没人接手就一直 busy 到下次启动。"""
    try:
        outcome = _parse(await pending)
    except Exception as error:
        logger.info("Late sandbox acquire ended: %s", type(error).__name__)
        return
    if isinstance(outcome, WorktreeRun):
        await close_worktree(outcome, "")


async def take_queued_slot(
    parent_thread_id: str, worker_id: str, queued: SandboxQueued, emit_state: EmitState
) -> WorktreeRun:
    """已派发的子代理排队等槽位：外发 ``queued`` 与位置变化，分到后外发 ``running``。

    等待放在可单独中止的 task 里：用户在卡片上取消排队中的子代理与取消运行中的一样生效。
    """
    from app.agent.constants import WORKER_PHASE_QUEUED, WORKER_PHASE_RUNNING
    from app.tools.delegate_cancel import await_subagent_task

    async def on_queued(update: SandboxQueued) -> None:
        await emit_state(WORKER_PHASE_QUEUED, update.event_fields())

    await on_queued(queued)
    task = asyncio.create_task(wait_for_slot(parent_thread_id, queued, on_queued))
    opened = await await_subagent_task(parent_thread_id, worker_id, task)
    if isinstance(opened, str):
        raise SandboxUnavailable(opened)
    await emit_state(WORKER_PHASE_RUNNING, {"worktree_branch": opened.branch})
    return opened


async def _dequeue(ticket: str) -> None:
    try:
        await _proxy().sandbox_dequeue(ticket=ticket)
    except Exception as error:
        # 宿主侧的票 90 秒没人轮询也会自动作废，这里失败不影响后面的人。
        logger.info("Sandbox dequeue failed: %s", type(error).__name__)


def _branch_hint(name: str, base: str, branch: str, changed: bool) -> str:
    """命名分支交付后的下一步（方案 §2.4.2 第 4–5 步）。"""
    if name == SUBAGENT_INTEGRATION_BRANCH:
        return "集成分支上的改动已提交；继续 branch_merge 其它分支，全部合完后 integration_apply。"
    if not changed:
        return f'分支 {name} 还没有改动；不再需要就 branch_delete(branch="{name}") 归还槽位。'
    return (
        f'审阅 `git diff {base[:12]}...{branch}`；满意就 branch_merge(branch="{name}") 合进集成分支，'
        f'不满意就 run(branch="{name}") 返工（派回原槽位），不要了就 branch_delete。'
        "不要在主工作区里自己 git merge 这个分支。"
    )


def _commit_message(task: str) -> str:
    subject = " ".join(task.split())[:_COMMIT_SUBJECT_MAX_CHARS] or "subagent changes"
    return f"stabledge operator: {subject}"


async def close_worktree(run: WorktreeRun, task: str) -> dict[str, Any]:
    """提交改动并归还槽位，返回给主 Agent 的分支概要；失败时如实返回错误，不抛出。"""
    try:
        # 命名分支的槽位保留现场（held）：返工、续聊派回原槽位，合并或丢弃后宿主收回。
        data = await _proxy().sandbox_release(scope_id=run.scope_id, keep=bool(run.name), message=_commit_message(task))
    except Exception as error:
        logger.warning("Sandbox release failed: %s", type(error).__name__)
        return {
            "branch": run.branch,
            "error": {
                "code": WORKTREE_FINISH_FAILED,
                "message": f"工作树收尾失败：{_gateway_message(error)}。改动保留在磁盘上，应用下次启动时提交到该分支。",
            },
        }
    branch = str(data.get("branch") or run.branch)
    changed = bool(data.get("changed"))
    summary: dict[str, Any] = {
        "branch": branch,
        "base": str(data.get("base") or run.base),
        "commits": int(data.get("commits") or 0),
        "changed": changed,
    }
    if run.name:
        summary["name"] = run.name
        if changed:
            summary["diff_stat"] = str(data.get("diff_stat") or "")
        summary["merge_hint"] = _branch_hint(run.name, summary["base"], branch, changed)
        return summary
    if changed:
        summary["diff_stat"] = str(data.get("diff_stat") or "")
        summary["merge_hint"] = (
            f"先审阅 `git diff {summary['base'][:12]}...{branch}`，再在主工作区 `git merge --no-ff {branch}`"
            f"（或 cherry-pick）；合并后 `git branch -d {branch}`。"
        )
    else:
        summary["note"] = "子代理没有留下改动，分支已删除。"
    return summary
