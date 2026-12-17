"""沙箱 / 分支接口把 ``repo`` 原样放进请求体（宿主 ``repo_scope::resolve`` 据此定位仓库）。"""

from __future__ import annotations

import unittest
from typing import Any
from unittest.mock import AsyncMock

from .routes import (
    _ROUTE_SANDBOX_ACQUIRE,
    _ROUTE_SANDBOX_APPLY,
    _ROUTE_SANDBOX_BRANCH_CREATE,
    _ROUTE_SANDBOX_BRANCH_DELETE,
)
from .sandbox_branch import SandboxBranchMixin
from .worktree import WorktreeMixin


class _Proxy(SandboxBranchMixin, WorktreeMixin):
    def __init__(self) -> None:
        self._post_json = AsyncMock(return_value={})

    def body(self, route: str) -> dict[str, Any]:
        return next(c.args[1] for c in self._post_json.await_args_list if c.args[0] == route)


class RepoBodyTests(unittest.IsolatedAsyncioTestCase):
    async def test_every_repo_aware_route_sends_the_repo(self) -> None:
        proxy = _Proxy()
        await proxy.sandbox_acquire(thread_id="t", ticket=None, wait_ms=0, branch="a", repo="app")
        await proxy.sandbox_branch_create(thread_id="t", branch="a", base=None, include_uncommitted=False, repo="app")
        await proxy.sandbox_branch_delete(thread_id="t", branch="a", repo="app")
        await proxy.sandbox_apply(thread_id="t", commit=False, target_branch_override=False, repo="app")
        for route in (
            _ROUTE_SANDBOX_ACQUIRE,
            _ROUTE_SANDBOX_BRANCH_CREATE,
            _ROUTE_SANDBOX_BRANCH_DELETE,
            _ROUTE_SANDBOX_APPLY,
        ):
            self.assertEqual(proxy.body(route)["repo"], "app", route)

    async def test_repo_defaults_to_null_so_the_host_infers_it(self) -> None:
        proxy = _Proxy()
        await proxy.sandbox_apply(thread_id="t", commit=False, target_branch_override=False)
        self.assertIsNone(proxy.body(_ROUTE_SANDBOX_APPLY)["repo"])


if __name__ == "__main__":
    unittest.main()
