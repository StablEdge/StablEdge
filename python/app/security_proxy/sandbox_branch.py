"""主 Agent 的子代理分支工作流与运行占用登记（宿主 ``routes::sandbox_branch`` / ``routes::subagent_activity``）。"""

from __future__ import annotations

from typing import Any

from .routes import (
    _ROUTE_SANDBOX_APPLY,
    _ROUTE_SANDBOX_BRANCH_CREATE,
    _ROUTE_SANDBOX_BRANCH_DELETE,
    _ROUTE_SANDBOX_BRANCH_LIST,
    _ROUTE_SANDBOX_BRANCH_MERGE,
    _ROUTE_SUBAGENT_ACTIVITY_REGISTER,
    _ROUTE_SUBAGENT_ACTIVITY_UNREGISTER,
)

# 合并 / 应用要占集成分支的槽位（宿主最多等 20 秒）并跑 git（宿主侧 120 秒超时），留余量。
_BRANCH_TIMEOUT_SECONDS = 180.0
#: 建分支与应用在非 git 项目里要拍影子仓库快照，第一次可能读整个项目（宿主单条 git 命令上限 300 秒）。
_SNAPSHOT_TIMEOUT_SECONDS = 600.0
_ACTIVITY_TIMEOUT_SECONDS = 10.0


def _dict(data: Any) -> dict[str, Any]:
    return dict(data) if isinstance(data, dict) else {}


class SandboxBranchMixin:
    async def sandbox_branch_create(
        self,
        *,
        thread_id: str,
        branch: str,
        base: str | None,
        include_uncommitted: bool,
        excludes: list[str] | None = None,
        repo: str | None = None,
    ) -> dict[str, Any]:
        """记录分支并在仓库里落 ref；返回完整分支名、起点与 ``base_dirty``。

        ``repo`` 是相对执行根目录的仓库；非 git 项目由宿主先刷新影子仓库快照（``excludes`` 是设置里
        补充的排除规则），结果带 ``shadow``。
        """
        body = {
            "thread_id": thread_id,
            "branch": branch,
            "base": base,
            "include_uncommitted": include_uncommitted,
            "excludes": excludes,
            "repo": repo,
        }
        return _dict(await self._post_json(_ROUTE_SANDBOX_BRANCH_CREATE, body, _SNAPSHOT_TIMEOUT_SECONDS))

    async def sandbox_branch_list(self, *, thread_id: str) -> dict[str, Any]:
        return _dict(
            await self._post_json(_ROUTE_SANDBOX_BRANCH_LIST, {"thread_id": thread_id}, _BRANCH_TIMEOUT_SECONDS)
        )

    async def sandbox_branch_delete(self, *, thread_id: str, branch: str, repo: str | None = None) -> dict[str, Any]:
        body = {"thread_id": thread_id, "branch": branch, "repo": repo}
        return _dict(await self._post_json(_ROUTE_SANDBOX_BRANCH_DELETE, body, _BRANCH_TIMEOUT_SECONDS))

    async def sandbox_branch_merge(self, *, thread_id: str, branch: str, strategy: str) -> dict[str, Any]:
        """合进集成分支：``status=merged``，或 ``status=conflict`` 与冲突文件。"""
        body = {"thread_id": thread_id, "branch": branch, "strategy": strategy}
        return _dict(await self._post_json(_ROUTE_SANDBOX_BRANCH_MERGE, body, _BRANCH_TIMEOUT_SECONDS))

    async def sandbox_apply(
        self, *, thread_id: str, commit: bool, target_branch_override: bool, repo: str | None = None
    ) -> dict[str, Any]:
        body = {
            "thread_id": thread_id,
            "commit": commit,
            "target_branch_override": target_branch_override,
            "repo": repo,
        }
        return _dict(await self._post_json(_ROUTE_SANDBOX_APPLY, body, _SNAPSHOT_TIMEOUT_SECONDS))

    async def subagent_activity_register(self, *, worker_id: str, thread_id: str) -> None:
        body = {"worker_id": worker_id, "thread_id": thread_id}
        await self._post_json(_ROUTE_SUBAGENT_ACTIVITY_REGISTER, body, _ACTIVITY_TIMEOUT_SECONDS)

    async def subagent_activity_unregister(self, *, worker_id: str) -> None:
        await self._post_json(_ROUTE_SUBAGENT_ACTIVITY_UNREGISTER, {"worker_id": worker_id}, _ACTIVITY_TIMEOUT_SECONDS)
