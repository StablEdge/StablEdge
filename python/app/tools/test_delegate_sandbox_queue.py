"""沙箱池满时排队取槽（方案 §2.4.1）：解析排队票、`repo` 随排队票一路带上、位置变化上报、取消时退票与迟到槽位归还。"""

from __future__ import annotations

import asyncio
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from app.tools import delegate_worktree
from app.tools.delegate_worktree import WorktreeRun

_RUN = WorktreeRun(scope_id="worktree-abc123", branch="stabledge/parent-abc123", base="0123456789ab", dirty=True)
_QUEUED = delegate_worktree.SandboxQueued(ticket="tk", position=2, busy=6, held=0, pool_size=6)


class SandboxQueueTests(unittest.IsolatedAsyncioTestCase):
    async def test_open_parses_queued_and_acquired(self) -> None:
        proxy = MagicMock()
        proxy.sandbox_acquire = AsyncMock(
            return_value={"status": "queued", "ticket": "tk", "position": 2, "busy": 6, "held": 0, "pool_size": 6}
        )
        with patch.object(delegate_worktree, "_proxy", return_value=proxy):
            self.assertEqual(await delegate_worktree.open_worktree("p"), _QUEUED)
        self.assertEqual(proxy.sandbox_acquire.await_args.kwargs["wait_ms"], 0)
        self.assertIsNone(proxy.sandbox_acquire.await_args.kwargs["repo"])

    async def test_repo_rides_along_with_the_queue_ticket(self) -> None:
        proxy = MagicMock()
        proxy.sandbox_acquire = AsyncMock(
            side_effect=[
                {"status": "queued", "ticket": "tk", "position": 1, "busy": 6, "held": 0, "pool_size": 6},
                {
                    "status": "acquired",
                    "scope_id": _RUN.scope_id,
                    "branch": _RUN.branch,
                    "base": _RUN.base,
                    "origin_root": "D:/w/app",
                    "scope_root": "D:/w",
                },
            ]
        )
        with patch.object(delegate_worktree, "_proxy", return_value=proxy):
            queued = await delegate_worktree.open_worktree("p", "login", "app")
            self.assertEqual(queued.repo, "app")
            opened = await delegate_worktree.wait_for_slot("p", queued, AsyncMock())
        self.assertEqual([c.kwargs["repo"] for c in proxy.sandbox_acquire.await_args_list], ["app", "app"])
        self.assertEqual((opened.origin_root, opened.scope_root), ("D:/w/app", "D:/w"))

    async def test_wait_reports_position_changes_until_acquired(self) -> None:
        proxy = MagicMock()
        proxy.sandbox_acquire = AsyncMock(
            side_effect=[
                {"status": "queued", "ticket": "tk", "position": 2, "busy": 6, "held": 0, "pool_size": 6},
                {"status": "queued", "ticket": "tk", "position": 1, "busy": 6, "held": 0, "pool_size": 6},
                {"status": "acquired", "scope_id": _RUN.scope_id, "branch": _RUN.branch, "base": _RUN.base},
            ]
        )
        seen: list[int] = []

        async def on_queued(update: delegate_worktree.SandboxQueued) -> None:
            seen.append(update.position)

        with patch.object(delegate_worktree, "_proxy", return_value=proxy):
            opened = await delegate_worktree.wait_for_slot("p", _QUEUED, on_queued)
        self.assertEqual(opened.scope_id, _RUN.scope_id)
        self.assertEqual(seen, [1])
        self.assertTrue(all(c.kwargs["ticket"] == "tk" for c in proxy.sandbox_acquire.await_args_list))

    async def test_cancelled_wait_gives_up_the_ticket(self) -> None:
        proxy = MagicMock()
        gate = asyncio.Event()

        async def hang(**_kwargs):
            await gate.wait()

        proxy.sandbox_acquire = AsyncMock(side_effect=hang)
        proxy.sandbox_dequeue = AsyncMock()
        with patch.object(delegate_worktree, "_proxy", return_value=proxy):
            task = asyncio.create_task(delegate_worktree.wait_for_slot("p", _QUEUED, AsyncMock()))
            await asyncio.sleep(0)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        proxy.sandbox_dequeue.assert_awaited_once_with(ticket="tk")

    async def test_slot_granted_after_cancel_is_released(self) -> None:
        proxy = MagicMock()
        gate = asyncio.Event()

        async def granted_late(**_kwargs):
            await gate.wait()
            return {"status": "acquired", "scope_id": _RUN.scope_id, "branch": _RUN.branch, "base": _RUN.base}

        proxy.sandbox_acquire = AsyncMock(side_effect=granted_late)
        proxy.sandbox_dequeue = AsyncMock()
        proxy.sandbox_release = AsyncMock(return_value={"branch": _RUN.branch, "changed": False})
        with patch.object(delegate_worktree, "_proxy", return_value=proxy):
            task = asyncio.create_task(delegate_worktree.wait_for_slot("p", _QUEUED, AsyncMock()))
            await asyncio.sleep(0)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            proxy.sandbox_release.assert_not_awaited()
            gate.set()
            await asyncio.gather(*delegate_worktree._late_drops)
        self.assertEqual(proxy.sandbox_release.await_args.kwargs["scope_id"], _RUN.scope_id)
        self.assertFalse(proxy.sandbox_release.await_args.kwargs["keep"])


if __name__ == "__main__":
    unittest.main()
