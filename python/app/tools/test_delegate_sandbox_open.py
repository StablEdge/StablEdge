"""可写子代理先亮卡片再准备沙箱：snapshotting → running / 失败收尾。"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from app.agent.subagent_runtime.constants import PHASE_SNAPSHOTTING
from app.tools import delegate_sandbox_open as so
from app.tools import delegate_worktree


class _FakeRun:
    def __init__(self) -> None:
        self.parent_thread_id = "t1"
        self.worker_id = "call-1"
        self.display_title = "改代码"
        self.name = "operator"
        self.sub_model = "m"
        self.isolated = False
        self.branch = ""
        self.repo = ""
        self.worktree = None
        self.queued = None
        self.card_shown = False
        self.events: list[tuple[str, dict]] = []

    async def emit_spawned(self) -> None:
        self.card_shown = True
        self.events.append(("worker_spawned", {"branch": self.branch}))

    async def emit(self, name: str, data: dict) -> None:
        self.events.append((name, data))

    async def _emit_state(self, phase: str, fields: dict) -> None:
        self.events.append(("worker_state", {"phase": phase, **fields}))


class OpenWithProgressTests(unittest.IsolatedAsyncioTestCase):
    async def test_spawn_first_then_snapshotting_then_running(self) -> None:
        run = _FakeRun()
        run.repo = "app"
        opened = delegate_worktree.WorktreeRun(
            scope_id="worktree-1", branch="stabledge/t1/task-x", base="abc", dirty=False
        )
        with (
            patch.object(
                so.delegate_branch, "ensure_task_branch", AsyncMock(return_value={"name": "task-x"})
            ) as ensure,
            patch.object(so.delegate_worktree, "open_worktree", AsyncMock(return_value=opened)) as open_mock,
        ):
            self.assertIsNone(await so.open_with_progress(run, ""))
        ensure.assert_awaited_once_with("t1", "call-1", "app", "")
        open_mock.assert_awaited_once_with("t1", "task-x", "app")
        names = [(name, data.get("phase")) for name, data in run.events]
        self.assertEqual(
            names, [("worker_spawned", None), ("worker_state", PHASE_SNAPSHOTTING), ("worker_state", "running")]
        )
        self.assertTrue(run.isolated)
        self.assertEqual(run.events[-1][1]["branch"], "task-x")
        self.assertIs(run.worktree, opened)

    async def test_failure_closes_the_card(self) -> None:
        run = _FakeRun()
        failure = '{"error": {"code": "worktree_unavailable", "message": "x"}}'
        with (
            patch.object(so.delegate_worktree, "open_worktree", AsyncMock(return_value=failure)),
            patch.object(so.delegate_branch, "discard_branch", AsyncMock()) as discard,
        ):
            self.assertEqual(await so.open_with_progress(run, "named"), failure)
        discard.assert_not_awaited()
        done = run.events[-1]
        self.assertEqual(done[0], "worker_done")
        self.assertFalse(done[1]["success"])
        self.assertEqual(done[1]["error_type"], so.SANDBOX_PREPARE_FAILED)

    async def test_card_already_shown_while_queued_is_not_spawned_again(self) -> None:
        run = _FakeRun()
        run.card_shown = True
        opened = delegate_worktree.WorktreeRun(scope_id="worktree-1", branch="b", base="abc", dirty=False)
        with patch.object(so.delegate_worktree, "open_worktree", AsyncMock(return_value=opened)):
            self.assertIsNone(await so.open_with_progress(run, "named"))
        names = [name for name, _ in run.events]
        self.assertNotIn("worker_spawned", names)
        self.assertEqual([data.get("phase") for _, data in run.events], [PHASE_SNAPSHOTTING, "running"])

    async def test_full_pool_leaves_queue_reporting_to_run(self) -> None:
        run = _FakeRun()
        queued = delegate_worktree.SandboxQueued(ticket="k", position=1, busy=6, held=0, pool_size=6)
        with patch.object(so.delegate_worktree, "open_worktree", AsyncMock(return_value=queued)):
            self.assertIsNone(await so.open_with_progress(run, "named"))
        self.assertIsNotNone(run.queued)
        self.assertEqual(run.events[-1][1].get("phase"), PHASE_SNAPSHOTTING)

    async def test_issue_dispatch_names_the_auto_branch_after_the_issue(self) -> None:
        run = _FakeRun()
        issue_id = "0a1b2c3d-0000-0000-0000-000000000000"
        opened = delegate_worktree.WorktreeRun(scope_id="worktree-1", branch="b", base="abc", dirty=False)
        with (
            patch.object(so.delegate_branch, "ensure_task_branch", AsyncMock(return_value={})) as ensure,
            patch.object(so.delegate_worktree, "open_worktree", AsyncMock(return_value=opened)) as open_mock,
        ):
            self.assertIsNone(await so.open_with_progress(run, "", issue_id))
        ensure.assert_awaited_once_with("t1", "call-1", "", issue_id)
        branch = open_mock.await_args.args[1]
        self.assertTrue(branch.startswith("issue-0a1b2c3d-"))
        self.assertEqual(run.branch, branch)
