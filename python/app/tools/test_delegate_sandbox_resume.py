"""沙箱子代理续跑派回原分支、分支已删时干净失败，以及只读 run 被取消时注销运行占用（方案 §2.4.2、§2.4.7）。"""

from __future__ import annotations

import asyncio
import json
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from app.agent.subagent_runtime import registry
from app.agent.subagents import SubAgentSpec
from app.tools import delegate_branch, delegate_dialog, delegate_worktree
from app.tools import delegate_constants as dc
from app.tools import test_delegate_dialog as dialog_tests
from app.tools.delegate import create_subagent_tool
from app.tools.delegate_worktree import WorktreeRun
from app.tools.test_delegate_dialog import THREAD, _config


class SandboxResumeTests(unittest.IsolatedAsyncioTestCase):
    setUp = dialog_tests.DelegateDialogTests.setUp
    tearDown = dialog_tests.DelegateDialogTests.tearDown
    _consume = dialog_tests.DelegateDialogTests._consume
    _patches = dialog_tests.DelegateDialogTests._patches
    _drain_jobs = dialog_tests.DelegateDialogTests._drain_jobs

    async def test_resume_reopens_the_same_branch_and_releases_it_again(self) -> None:
        self.registry.register(
            SubAgentSpec(
                name="maker",
                description="可写",
                capability=dc.SUBAGENT_CAPABILITY_OPERABLE,
                steerable=True,
                dialog=True,
            )
        )
        slot = WorktreeRun(scope_id="s1", branch="stabledge/t/login", base="b", dirty=False, name="login")
        opened = AsyncMock(return_value=slot)
        closed = AsyncMock(return_value={"branch": slot.branch, "changed": True})
        p = self._patches()
        with (
            p[0],
            p[1],
            p[2],
            p[3],
            p[4],
            p[5],
            patch.object(delegate_worktree, "open_worktree", new=opened),
            patch.object(delegate_worktree, "close_worktree", new=closed),
        ):
            tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
            await tool.ainvoke({"name": "maker", "task": "改", "branch": "login", "wait": True}, config=_config("w1"))
            self.assertIsNotNone(registry.find_idle(THREAD, "w1"))
            await delegate_dialog.message(THREAD, "w1", "再改一处", wait=True, meta=_config("w2")["metadata"])
        self.assertEqual([c.args for c in opened.await_args_list], [(THREAD, "login", ""), (THREAD, "login", "")])
        self.assertEqual(closed.await_count, 2)
        self.assertIn("[Isolated worktree]", self.states[1]["messages"][-1].content)

    async def test_resume_fails_cleanly_when_the_branch_is_gone(self) -> None:
        self.registry.register(
            SubAgentSpec(name="maker", description="可写", capability=dc.SUBAGENT_CAPABILITY_OPERABLE, dialog=True)
        )
        slot = WorktreeRun(scope_id="s1", branch="stabledge/t/login", base="b", dirty=False, name="login")
        gone = json.dumps({"error": {"code": "unknown_branch", "message": "分支已删除"}})
        opened = AsyncMock(side_effect=[slot, gone])
        p = self._patches()
        with (
            p[0],
            p[1],
            p[2],
            p[3],
            p[4],
            p[5],
            patch.object(delegate_worktree, "open_worktree", new=opened),
            patch.object(delegate_worktree, "close_worktree", new=AsyncMock(return_value={})),
        ):
            tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
            await tool.ainvoke({"name": "maker", "task": "改", "branch": "login", "wait": True}, config=_config("w1"))
            result = await delegate_dialog.message(THREAD, "w1", "再改", wait=True, meta=_config("w2")["metadata"])
        self.assertEqual(json.loads(result)["error"]["code"], "unknown_branch")
        # 原实例挂回空闲，还能再追问。
        self.assertIsNotNone(registry.find_idle(THREAD, "w1"))

    async def test_readonly_run_unregisters_activity_even_when_cancelled(self) -> None:
        register, unregister = AsyncMock(return_value=True), AsyncMock()

        async def cancelled(*_args, **_kwargs):
            raise asyncio.CancelledError

        p = self._patches()
        with (
            p[0],
            p[2],
            p[3],
            p[4],
            p[5],
            patch("app.tools.delegate_run.consume_subagent_events", new=cancelled),
            patch.object(delegate_branch, "register_activity", new=register),
            patch.object(delegate_branch, "unregister_activity", new=unregister),
        ):
            tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
            with self.assertRaises(asyncio.CancelledError):
                await tool.ainvoke({"name": "mute", "task": "查", "wait": True}, config=_config("w9"))
        register.assert_awaited_once_with("w9", THREAD)
        unregister.assert_awaited_once_with("w9")


if __name__ == "__main__":
    unittest.main()
