"""沙箱里的 operator（默认 / isolated=true）：在宿主签发的工作树作用域里跑，不占实例锁，结束必收尾。"""

from __future__ import annotations

import asyncio
import json
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
from pydantic import ValidationError

from app.agent.nodes.tool_execution import partition_tool_calls
from app.agent.subagents import SUBAGENT_OPERATOR, SUBAGENT_RESEARCHER, SubAgentRegistry, SubAgentSpec
from app.primitives.messages import AIMessage
from app.runtime.context import current_fs_scope, current_thread_id, fs_scope_override, fs_scope_thread_id
from app.tools import delegate_branch, delegate_worktree
from app.tools.delegate import create_subagent_tool
from app.tools.delegate_constants import (
    SUBAGENT_CAPABILITY_OPERABLE,
    SUBAGENT_CAPABILITY_READONLY,
    SUBAGENT_TOOL_NAME,
)
from app.tools.delegate_worktree import WorktreeRun

_RUN = WorktreeRun(scope_id="worktree-abc123", branch="stabledge/parent-abc123", base="0123456789ab", dirty=True)
_AUTO_BRANCH = "task-0a1b2c3d"
_SUMMARY = {"branch": _RUN.branch, "base": _RUN.base, "commits": 1, "changed": True, "diff_stat": " a.txt | 1 +"}


def _registry() -> SubAgentRegistry:
    registry = SubAgentRegistry()
    registry.register(SubAgentSpec(name=SUBAGENT_OPERATOR, description="操作", capability=SUBAGENT_CAPABILITY_OPERABLE))
    registry.register(
        SubAgentSpec(name=SUBAGENT_RESEARCHER, description="只读", capability=SUBAGENT_CAPABILITY_READONLY)
    )
    return registry


class FsScopeTests(unittest.TestCase):
    def test_falls_back_to_the_conversation_thread(self) -> None:
        token = current_thread_id.set("parent-thread")
        try:
            self.assertEqual(fs_scope_thread_id(), "parent-thread")
            with fs_scope_override("worktree-x"):
                self.assertEqual(fs_scope_thread_id(), "worktree-x")
                self.assertEqual(current_thread_id.get(), "parent-thread")
            self.assertIsNone(current_fs_scope.get())
        finally:
            current_thread_id.reset(token)


class IsolatedOperatorRunTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.thread_token = current_thread_id.set("parent-thread")

    async def asyncTearDown(self) -> None:
        current_thread_id.reset(self.thread_token)

    async def _invoke(self, args: dict, *, consume, opened=_RUN, closed=_SUMMARY):
        store = MagicMock()
        store.acquire = AsyncMock()
        store.commit = AsyncMock()
        self.open_mock = AsyncMock(return_value=opened)
        self.close_mock = AsyncMock(return_value=closed)
        self.dispatch = AsyncMock()
        self.ensure_mock = AsyncMock(return_value={"name": _AUTO_BRANCH})
        self.register_mock = AsyncMock(return_value=True)
        self.discard_mock = AsyncMock()
        with (
            patch.object(delegate_branch, "ensure_task_branch", new=self.ensure_mock),
            patch.object(delegate_branch, "register_activity", new=self.register_mock),
            patch.object(delegate_branch, "unregister_activity", new=AsyncMock()),
            patch.object(delegate_branch, "discard_branch", new=self.discard_mock),
            patch("app.tools.delegate.SubagentStore", return_value=store),
            patch("app.agent.graph.build_agent_graph", return_value=MagicMock()),
            patch("app.tools.delegate_run.consume_subagent_events", new=consume),
            patch("app.tools.delegate_run.dispatch", new=self.dispatch),
            patch("app.tools.delegate_run.record_subagent_run"),
            patch.object(delegate_worktree, "open_worktree", new=self.open_mock),
            patch.object(delegate_worktree, "close_worktree", new=self.close_mock),
        ):
            tool = create_subagent_tool(MagicMock(), _registry(), [], MagicMock())
            result = await tool.ainvoke(
                {"wait": True, **args},
                config={"metadata": {"tool_call_id": "call-iso", "model_config": {"agent": "m"}}},
            )
        return result, store

    async def test_runs_in_the_worktree_scope_without_the_instance_lock(self) -> None:
        observed: dict = {}

        async def consume(_graph, state, _config, *, worker_id, emit):
            observed["scope"] = fs_scope_thread_id()
            observed["task"] = state["messages"][-1].content
            return {"messages": [AIMessage(content="改好了")], "iteration": 1}

        result, store = await self._invoke(
            {"name": SUBAGENT_OPERATOR, "task": "改 a.txt", "isolated": True}, consume=consume
        )

        payload = json.loads(result)
        self.assertTrue(payload["isolated"])
        self.assertEqual(payload["worktree"], _SUMMARY)
        self.assertEqual(payload["answer"], "改好了")
        self.assertEqual(observed["scope"], _RUN.scope_id)
        self.assertIn("[Isolated worktree]", observed["task"])
        self.assertIn(_RUN.branch, observed["task"])
        self.assertIn("改 a.txt", observed["task"])
        self.assertEqual(fs_scope_thread_id(), "parent-thread")
        store.acquire.assert_not_awaited()
        store.commit.assert_not_awaited()
        self.ensure_mock.assert_awaited_once_with("parent-thread", "call-iso", "", "")
        self.open_mock.assert_awaited_once_with("parent-thread", _AUTO_BRANCH, "")
        self.close_mock.assert_awaited_once()
        # 沙箱里的由宿主取槽时登记运行占用，sidecar 不重复登记。
        self.register_mock.assert_not_awaited()
        spawned = next(c.args[1] for c in self.dispatch.await_args_list if c.args[0] == "worker_spawned")
        self.assertTrue(spawned["isolated"])
        # 卡片先于沙箱准备亮出（方案 5e「影子快照进度」），工作树分支随 running 补发。
        self.assertIsNone(spawned["worktree_branch"])
        # 卡片先按预测名显示，宿主实际建出的分支名随 running 校正。
        self.assertEqual(spawned["branch"], delegate_branch.auto_branch_name(spawned["worker_id"]))
        self.assertIsNone(spawned["instance_id"])
        running = next(
            c.args[1]
            for c in self.dispatch.await_args_list
            if c.args[0] == "worker_state" and c.args[1]["phase"] == "running"
        )
        self.assertEqual(running["worktree_branch"], _RUN.branch)
        self.assertEqual(running["branch"], _AUTO_BRANCH)

    async def test_queued_run_waits_for_a_slot_then_runs_in_it(self) -> None:
        observed: dict = {}

        async def consume(_graph, _state, _config, *, worker_id, emit):
            observed["scope"] = fs_scope_thread_id()
            return {"messages": [AIMessage(content="好了")], "iteration": 1}

        queued = delegate_worktree.SandboxQueued(ticket="tk", position=1, busy=6, held=0, pool_size=6)
        with patch.object(delegate_worktree, "wait_for_slot", new=AsyncMock(return_value=_RUN)):
            result, _store = await self._invoke(
                {"name": SUBAGENT_OPERATOR, "task": "改", "isolated": True}, consume=consume, opened=queued
            )

        self.assertTrue(json.loads(result)["isolated"])
        self.assertEqual(observed["scope"], _RUN.scope_id)
        names = [c.args[0] for c in self.dispatch.await_args_list]
        spawned = next(c.args[1] for c in self.dispatch.await_args_list if c.args[0] == "worker_spawned")
        self.assertTrue(spawned["isolated"])
        self.assertIsNone(spawned["worktree_branch"])
        phases = [c.args[1]["phase"] for c in self.dispatch.await_args_list if c.args[0] == "worker_state"]
        self.assertEqual(phases, ["snapshotting", "queued", "running"])
        self.assertLess(names.index("worker_spawned"), names.index("worker_state"))
        self.close_mock.assert_awaited_once()

    async def test_failed_run_still_closes_the_worktree_and_reports_the_branch(self) -> None:
        async def consume(*_args, **_kwargs):
            raise RuntimeError("boom")

        result, _store = await self._invoke(
            {"name": SUBAGENT_OPERATOR, "task": "改 a.txt", "isolated": True}, consume=consume
        )

        payload = json.loads(result)
        self.assertIn("Subagent execution failed", payload["error"])
        self.assertEqual(payload["worktree"], _SUMMARY)
        self.close_mock.assert_awaited_once()

    async def test_outer_cancellation_still_closes_the_worktree(self) -> None:
        async def consume(*_args, **_kwargs):
            raise asyncio.CancelledError

        with self.assertRaises(asyncio.CancelledError):
            await self._invoke({"name": SUBAGENT_OPERATOR, "task": "改", "isolated": True}, consume=consume)
        self.close_mock.assert_awaited_once()

    async def test_unavailable_worktree_closes_the_card_as_failed(self) -> None:
        error = json.dumps({"error": {"code": delegate_worktree.WORKTREE_UNAVAILABLE, "message": "不是 git 仓库"}})
        consume = AsyncMock()

        result, _store = await self._invoke(
            {"name": SUBAGENT_OPERATOR, "task": "改", "isolated": True}, consume=consume, opened=error
        )

        self.assertEqual(result, error)
        consume.assert_not_awaited()
        self.close_mock.assert_not_awaited()
        # 自动建的分支没用上，删掉。
        self.discard_mock.assert_awaited_once_with("parent-thread", _AUTO_BRANCH)
        names = [c.args[0] for c in self.dispatch.await_args_list]
        self.assertLess(names.index("worker_spawned"), names.index("worker_done"))
        done = next(c.args[1] for c in self.dispatch.await_args_list if c.args[0] == "worker_done")
        self.assertFalse(done["success"])
        self.assertEqual(done["error_type"], "SandboxPrepareFailed")

    async def test_researcher_cannot_be_isolated(self) -> None:
        result, _store = await self._invoke(
            {"name": SUBAGENT_RESEARCHER, "task": "查", "isolated": True}, consume=AsyncMock()
        )

        self.assertEqual(json.loads(result)["error"]["code"], "workspace_operable_only")
        self.open_mock.assert_not_awaited()

    async def test_researcher_cannot_take_a_branch_or_workspace(self) -> None:
        for extra in ({"branch": "a"}, {"workspace": "sandbox"}, {"repo": "app"}):
            result, _store = await self._invoke(
                {"name": SUBAGENT_RESEARCHER, "task": "查", **extra}, consume=AsyncMock()
            )
            self.assertEqual(json.loads(result)["error"]["code"], "workspace_operable_only")
        self.open_mock.assert_not_awaited()

    async def test_operator_defaults_to_sandbox_and_uses_the_given_branch(self) -> None:
        async def consume(*_args, **_kwargs):
            return {"messages": [AIMessage(content="好了")], "iteration": 1}

        named = WorktreeRun(scope_id="s", branch="stabledge/p/login", base="b", dirty=False, name="login")
        result, store = await self._invoke(
            {"name": SUBAGENT_OPERATOR, "task": "改", "branch": "login", "repo": " web "},
            consume=consume,
            opened=named,
        )

        self.assertTrue(json.loads(result)["isolated"])
        self.ensure_mock.assert_not_awaited()
        self.open_mock.assert_awaited_once_with("parent-thread", "login", "web")
        store.acquire.assert_not_awaited()

    async def test_direct_operator_needs_instance_id_and_registers_activity(self) -> None:
        async def consume(*_args, **_kwargs):
            return {"messages": [AIMessage(content="好了")], "iteration": 1}

        missing, _store = await self._invoke(
            {"name": SUBAGENT_OPERATOR, "task": "改", "workspace": "direct"}, consume=consume
        )
        self.assertEqual(json.loads(missing)["error"]["code"], "instance_id_required")

        with patch("app.tools.delegate_run.steps.commit_instance", new=AsyncMock(return_value={})):
            _result, store = await self._invoke(
                {"name": SUBAGENT_OPERATOR, "task": "改", "workspace": "direct", "instance_id": "w"},
                consume=consume,
            )
        store.acquire.assert_awaited_once()
        self.open_mock.assert_not_awaited()
        self.register_mock.assert_awaited_once_with("call-iso", "parent-thread")

    async def test_isolated_or_branch_conflicts_with_direct(self) -> None:
        for extra in ({"isolated": True}, {"branch": "login"}):
            with self.assertRaises(ValidationError):
                await self._invoke(
                    {"name": SUBAGENT_OPERATOR, "task": "改", "workspace": "direct", **extra}, consume=AsyncMock()
                )
        self.open_mock.assert_not_awaited()


class ParallelGroupingTests(unittest.TestCase):
    def _call(self, call_id: str, **args) -> dict:
        return {"id": call_id, "name": SUBAGENT_TOOL_NAME, "args": {"task": "t", **args}}

    def test_isolated_operators_share_a_parallel_group(self) -> None:
        groups = partition_tool_calls(
            [
                self._call("a", name=SUBAGENT_OPERATOR, isolated=True),
                self._call("b", name=SUBAGENT_OPERATOR, isolated=True),
                self._call("c", name=SUBAGENT_RESEARCHER),
            ]
        )
        self.assertEqual([(parallel, len(calls)) for parallel, calls in groups], [(True, 3)])

    def test_plain_operators_are_grouped_in_parallel_and_guarded_at_dispatch(self) -> None:
        groups = partition_tool_calls(
            [
                self._call("a", name=SUBAGENT_OPERATOR, instance_id="x"),
                self._call("b", name=SUBAGENT_OPERATOR, isolated=False, instance_id="y"),
            ]
        )
        self.assertEqual([parallel for parallel, _ in groups], [True])


class DirectWriterTests(unittest.TestCase):
    def test_only_one_direct_operator_per_thread(self) -> None:
        self.assertIsNone(delegate_worktree.claim_direct("t-direct"))
        try:
            busy = delegate_worktree.claim_direct("t-direct")
            self.assertEqual(json.loads(busy)["error"]["code"], delegate_worktree.DIRECT_BUSY)
            self.assertIsNone(delegate_worktree.claim_direct("t-other"))
            delegate_worktree.release_direct("t-other")
        finally:
            delegate_worktree.release_direct("t-direct")
        self.assertIsNone(delegate_worktree.claim_direct("t-direct"))
        delegate_worktree.release_direct("t-direct")


class CloseWorktreeTests(unittest.IsolatedAsyncioTestCase):
    async def test_changed_branch_carries_stat_and_merge_hint(self) -> None:
        proxy = MagicMock()
        proxy.sandbox_release = AsyncMock(
            return_value={"branch": _RUN.branch, "base": _RUN.base, "commits": 2, "changed": True, "diff_stat": "x"}
        )
        with patch.object(delegate_worktree, "_proxy", return_value=proxy):
            summary = await delegate_worktree.close_worktree(_RUN, "  修复\n登录  按钮 ")

        self.assertEqual(summary["commits"], 2)
        self.assertEqual(summary["diff_stat"], "x")
        self.assertIn(f"git merge --no-ff {_RUN.branch}", summary["merge_hint"])
        kwargs = proxy.sandbox_release.await_args.kwargs
        self.assertEqual(kwargs["message"], "stabledge operator: 修复 登录 按钮")
        self.assertFalse(kwargs["keep"])

    async def test_untouched_worktree_says_so(self) -> None:
        proxy = MagicMock()
        proxy.sandbox_release = AsyncMock(return_value={"branch": _RUN.branch, "commits": 0, "changed": False})
        with patch.object(delegate_worktree, "_proxy", return_value=proxy):
            summary = await delegate_worktree.close_worktree(_RUN, "看看")

        self.assertFalse(summary["changed"])
        self.assertNotIn("merge_hint", summary)

    async def test_gateway_failure_is_reported_not_raised(self) -> None:
        request = httpx.Request("POST", "http://gw/secure/sandbox/release")
        response = httpx.Response(500, json={"error": {"message": "WORKTREE_GIT_FAILED: 被占用"}}, request=request)
        proxy = MagicMock()
        proxy.sandbox_release = AsyncMock(side_effect=httpx.HTTPStatusError("x", request=request, response=response))
        with patch.object(delegate_worktree, "_proxy", return_value=proxy):
            summary = await delegate_worktree.close_worktree(_RUN, "t")

        self.assertEqual(summary["error"]["code"], delegate_worktree.WORKTREE_FINISH_FAILED)
        self.assertIn("被占用", summary["error"]["message"])

    def test_brief_mentions_dirty_tree_only_when_dirty(self) -> None:
        self.assertIn("Uncommitted changes", _RUN.brief())
        clean = WorktreeRun(scope_id="s", branch="b", base="c", dirty=False)
        self.assertNotIn("Uncommitted changes", clean.brief())

    def test_brief_asks_for_reinstall_when_dependencies_changed(self) -> None:
        reused = WorktreeRun(scope_id="s", branch="b", base="c", dirty=False, deps_changed=("package.json",))
        self.assertIn("Dependencies changed (package.json)", reused.brief())
        fresh = WorktreeRun(scope_id="s", branch="b", base="c", dirty=False, fresh=True)
        self.assertIn("This is a new worktree", fresh.brief())

    def test_brief_names_the_repo_only_when_scoped_below_the_exec_root(self) -> None:
        plain = WorktreeRun(scope_id="s", branch="b", base="c", dirty=False, origin_root="D:/w")
        self.assertNotIn("maps only to repository", plain.brief())
        scoped = WorktreeRun(scope_id="s", branch="b", base="c", dirty=False, origin_root="D:/w/app", scope_root="D:/w")
        self.assertIn("maps only to repository D:/w/app", scoped.brief())
        self.assertIn("execution root D:/w", scoped.brief())


if __name__ == "__main__":
    unittest.main()
