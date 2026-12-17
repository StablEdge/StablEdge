from __future__ import annotations

from typing import Any

from .routes import (
    _ROUTE_SANDBOX_ACQUIRE,
    _ROUTE_SANDBOX_DEQUEUE,
    _ROUTE_SANDBOX_RELEASE,
    _ROUTE_WORKTREE_CREATE,
    _ROUTE_WORKTREE_FINISH,
)

# 检出整棵工作树、提交大批改动可能要一阵（宿主侧 git 超时 120 秒，留余量）。
_WORKTREE_TIMEOUT_SECONDS = 150.0
# 沙箱分配：宿主长轮询最多 25 秒，之后才可能检出新槽位（同样受 120 秒 git 超时约束）。
_SANDBOX_ACQUIRE_TIMEOUT_SECONDS = 180.0
_SANDBOX_DEQUEUE_TIMEOUT_SECONDS = 10.0


class WorktreeMixin:
    async def worktree_create(self, *, thread_id: str) -> dict[str, Any]:
        """为对话绑定的本地 git 项目建一份隔离工作树，返回作用域 id 与分支。"""
        data = await self._post_json(_ROUTE_WORKTREE_CREATE, {"thread_id": thread_id}, _WORKTREE_TIMEOUT_SECONDS)
        return dict(data) if isinstance(data, dict) else {}

    async def worktree_finish(self, *, scope_id: str, message: str) -> dict[str, Any]:
        """提交工作树改动并移除目录，返回分支、提交数与 diff --stat。"""
        data = await self._post_json(
            _ROUTE_WORKTREE_FINISH,
            {"scope_id": scope_id, "message": message},
            _WORKTREE_TIMEOUT_SECONDS,
        )
        return dict(data) if isinstance(data, dict) else {}

    async def sandbox_acquire(
        self,
        *,
        thread_id: str,
        ticket: str | None,
        wait_ms: int,
        branch: str | None = None,
        repo: str | None = None,
    ) -> dict[str, Any]:
        """分配沙箱槽位并检出 ``branch``（本对话 ``branch_create`` 建的短名；空 = 切新分支）。

        ``repo`` 是相对执行根目录的仓库（执行根目录是多个仓库的父目录时用）。
        返回 ``status=acquired``（作用域、分支）或 ``status=queued``（票号与排队位置）。
        """
        data = await self._post_json(
            _ROUTE_SANDBOX_ACQUIRE,
            {"thread_id": thread_id, "ticket": ticket, "wait_ms": wait_ms, "branch": branch, "repo": repo},
            _SANDBOX_ACQUIRE_TIMEOUT_SECONDS,
        )
        return dict(data) if isinstance(data, dict) else {}

    async def sandbox_dequeue(self, *, ticket: str) -> None:
        """放弃排队位置。"""
        await self._post_json(_ROUTE_SANDBOX_DEQUEUE, {"ticket": ticket}, _SANDBOX_DEQUEUE_TIMEOUT_SECONDS)

    async def sandbox_release(self, *, scope_id: str, keep: bool, message: str) -> dict[str, Any]:
        """提交沙箱改动并归还槽位；返回分支、提交数、diff --stat 与是否保留（held）。"""
        data = await self._post_json(
            _ROUTE_SANDBOX_RELEASE,
            {"scope_id": scope_id, "keep": keep, "message": message},
            _WORKTREE_TIMEOUT_SECONDS,
        )
        return dict(data) if isinstance(data, dict) else {}
