"""分支工作流（方案 §2.4.2–§2.4.3、§2.4.7）：分支动作转发宿主、组合约束、提交审批、运行占用登记。

续跑派回原分支见 ``test_delegate_sandbox_resume.py``。
"""

from __future__ import annotations

import json
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

import httpx

from app.agent.services.special_approval import (
    INTEGRATION_COMMIT_ACTION_NAME,
    integration_commit_needs_approval,
    special_approval_display,
)
from app.agent.services.tool_protocol import is_integration_commit
from app.agent.services.unattended_policy import META_UNATTENDED
from app.agent.subagents import SUBAGENT_BUILDER, create_default_registry
from app.config import config as app_config
from app.primitives.messages import AIMessage
from app.tools import delegate_branch
from app.tools import delegate_constants as dc
from app.tools.delegate import create_subagent_tool

_PARENT = "parent-branch"


def _host_error(message: str) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", "http://gw/secure/sandbox/branch/create")
    response = httpx.Response(409, json={"error": {"message": message}}, request=request)
    return httpx.HTTPStatusError("x", request=request, response=response)


class BranchActionTests(unittest.IsolatedAsyncioTestCase):
    async def _handle(self, action: str, args: dict, meta: dict | None = None, **proxy_methods) -> dict:
        proxy = MagicMock()
        for name, value in proxy_methods.items():
            setattr(proxy, name, value)
        self.proxy = proxy
        with patch.object(delegate_branch, "_proxy", return_value=proxy):
            return json.loads(await delegate_branch.handle(action, _PARENT, args, meta or {}))

    async def test_create_passes_base_and_hints_about_dirty_tree(self) -> None:
        create = AsyncMock(return_value={"name": "login", "base_dirty": True, "dirty_files": ["a.txt"]})
        payload = await self._handle(
            dc.SUBAGENT_ACTION_BRANCH_CREATE,
            {"branch": " login ", "base": "main", "include_uncommitted": False, "repo": " app "},
            sandbox_branch_create=create,
        )
        create.assert_awaited_once_with(
            thread_id=_PARENT, branch="login", base="main", include_uncommitted=False, excludes=[], repo="app"
        )
        self.assertTrue(payload["ok"])
        self.assertIn("include_uncommitted=true", payload["next"])

    async def test_commit_precheck_rejects_shadow_before_approval(self) -> None:
        proxy = MagicMock()
        proxy.sandbox_branch_list = AsyncMock(return_value={"branches": [{"name": "integration", "shadow": True}]})
        with patch.object(delegate_branch, "_proxy", return_value=proxy):
            blocked = await delegate_branch.commit_blocked(_PARENT)
        self.assertEqual(json.loads(blocked)["error"]["code"], delegate_branch.ERR_NOT_A_GIT_REPO)
        proxy.sandbox_branch_list = AsyncMock(return_value={"branches": [{"name": "integration", "shadow": False}]})
        with patch.object(delegate_branch, "_proxy", return_value=proxy):
            self.assertIsNone(await delegate_branch.commit_blocked(_PARENT))
        proxy.sandbox_branch_list = AsyncMock(side_effect=RuntimeError("down"))
        with patch.object(delegate_branch, "_proxy", return_value=proxy):
            self.assertIsNone(await delegate_branch.commit_blocked(_PARENT))

    async def test_create_sends_shadow_rules_and_explains_snapshot(self) -> None:
        snapshot = {"commit": "c1", "first": True, "files": 3, "skipped_large": ["big.bin"], "elapsed_ms": 12}
        create = AsyncMock(return_value={"name": "a", "base_dirty": False, "shadow": snapshot})
        rules = [" secret/ ", "", "secret/", "bad\nrule", "x" * (dc.SUBAGENT_SHADOW_RULE_MAX_CHARS + 1)]
        with patch.object(app_config, "subagent_shadow_excludes", rules):
            payload = await self._handle(
                dc.SUBAGENT_ACTION_BRANCH_CREATE, {"branch": "a"}, sandbox_branch_create=create
            )
        self.assertEqual(create.await_args.kwargs["excludes"], ["secret/"])
        self.assertIn("影子仓库", payload["next"])
        self.assertIn("big.bin", payload["next"])

    async def test_shadow_apply_hint_and_codes(self) -> None:
        applied = AsyncMock(return_value={"status": "applied", "files": ["a.txt"], "shadow": True})
        payload = await self._handle(dc.SUBAGENT_ACTION_INTEGRATION_APPLY, {}, sandbox_apply=applied)
        self.assertIn("不是 git 仓库", payload["next"])
        for code in ("not_a_git_repo", "shadow_too_large"):
            refused = await self._handle(
                dc.SUBAGENT_ACTION_INTEGRATION_APPLY,
                {"commit": True},
                sandbox_apply=AsyncMock(side_effect=_host_error(f"{code}: 详情")),
            )
            self.assertEqual(refused["error"]["code"], code)

    async def test_branch_is_required_except_for_list_and_apply(self) -> None:
        for action in (
            dc.SUBAGENT_ACTION_BRANCH_CREATE,
            dc.SUBAGENT_ACTION_BRANCH_MERGE,
            dc.SUBAGENT_ACTION_BRANCH_DELETE,
        ):
            payload = await self._handle(action, {"branch": "  "})
            self.assertEqual(payload["error"]["code"], delegate_branch.ERR_BRANCH_REQUIRED)
        listed = await self._handle(
            dc.SUBAGENT_ACTION_BRANCH_LIST, {}, sandbox_branch_list=AsyncMock(return_value={"branches": []})
        )
        self.assertEqual(listed["branches"], [])

    async def test_host_constraint_codes_pass_through(self) -> None:
        for code in ("branch_exists", "unknown_branch", "branch_busy", "integration_pending"):
            payload = await self._handle(
                dc.SUBAGENT_ACTION_BRANCH_CREATE,
                {"branch": "a"},
                sandbox_branch_create=AsyncMock(side_effect=_host_error(f"{code}: 详情")),
            )
            self.assertEqual(payload["error"], {"code": code, "message": "详情"})
        other = await self._handle(
            dc.SUBAGENT_ACTION_BRANCH_DELETE,
            {"branch": "a"},
            sandbox_branch_delete=AsyncMock(side_effect=_host_error("WORKTREE_GIT_FAILED: 坏了")),
        )
        self.assertEqual(other["error"]["code"], delegate_branch.ERR_BRANCH_FAILED)

    async def test_merge_conflict_points_to_the_integration_branch(self) -> None:
        merge = AsyncMock(return_value={"status": "conflict", "conflict_files": ["src/a.rs"]})
        payload = await self._handle(
            dc.SUBAGENT_ACTION_BRANCH_MERGE, {"branch": "b", "strategy": "squash"}, sandbox_branch_merge=merge
        )
        merge.assert_awaited_once_with(thread_id=_PARENT, branch="b", strategy="squash")
        self.assertIn("src/a.rs", payload["next"])
        self.assertIn(f'branch="{dc.SUBAGENT_INTEGRATION_BRANCH}"', payload["next"])

    async def test_apply_statuses_carry_next_steps(self) -> None:
        for status in ("applied", "workspace_conflict", "base_branch_changed", "base_root_missing", "conflict"):
            apply = AsyncMock(return_value={"status": status})
            payload = await self._handle(
                dc.SUBAGENT_ACTION_INTEGRATION_APPLY, {"target_branch_override": True}, sandbox_apply=apply
            )
            self.assertTrue(payload["next"], status)
            apply.assert_awaited_once_with(thread_id=_PARENT, commit=False, target_branch_override=True, repo=None)

    async def test_repo_required_lists_candidates_as_a_field(self) -> None:
        message = 'repo_required: 执行根目录下有多个仓库 candidates=["app","lib/core"]'
        payload = await self._handle(
            dc.SUBAGENT_ACTION_INTEGRATION_APPLY,
            {},
            sandbox_apply=AsyncMock(side_effect=_host_error(message)),
        )
        self.assertEqual(payload["error"]["code"], "repo_required")
        self.assertEqual(payload["error"]["candidates"], ["app", "lib/core"])
        self.assertNotIn("candidates=", payload["error"]["message"])
        apply = AsyncMock(return_value={"status": "applied"})
        await self._handle(dc.SUBAGENT_ACTION_INTEGRATION_APPLY, {"repo": "lib/core"}, sandbox_apply=apply)
        self.assertEqual(apply.await_args.kwargs["repo"], "lib/core")

    async def test_list_groups_branches_by_repo_only_when_there_are_several(self) -> None:
        one = [{"name": "a", "repo_key": "k1", "base_root": "D:/w/app"}]
        listed = await self._handle(
            dc.SUBAGENT_ACTION_BRANCH_LIST, {}, sandbox_branch_list=AsyncMock(return_value={"branches": one})
        )
        self.assertNotIn("repos", listed)
        two = [*one, {"name": "integration", "repo_key": "k2", "base_root": "D:/w/lib"}]
        listed = await self._handle(
            dc.SUBAGENT_ACTION_BRANCH_LIST, {}, sandbox_branch_list=AsyncMock(return_value={"branches": two})
        )
        self.assertEqual(
            listed["repos"],
            [
                {"base_root": "D:/w/app", "branches": ["a"]},
                {"base_root": "D:/w/lib", "branches": ["integration"]},
            ],
        )

    async def test_apply_is_refused_unattended(self) -> None:
        apply = AsyncMock()
        payload = await self._handle(
            dc.SUBAGENT_ACTION_INTEGRATION_APPLY, {}, {META_UNATTENDED: True}, sandbox_apply=apply
        )
        self.assertEqual(payload["error"]["code"], delegate_branch.ERR_APPLY_UNATTENDED)
        apply.assert_not_awaited()

    async def test_tool_routes_branch_actions_to_the_host(self) -> None:
        with patch.object(delegate_branch, "handle", new=AsyncMock(return_value="{}")) as handle:
            tool = create_subagent_tool(MagicMock(), create_default_registry(), [], MagicMock())
            from app.runtime.context import current_thread_id

            token = current_thread_id.set(_PARENT)
            try:
                await tool.ainvoke({"action": "branch_merge", "branch": "b"}, config={"metadata": {}})
            finally:
                current_thread_id.reset(token)
        action, parent, args, _meta = handle.await_args.args
        self.assertEqual((action, parent, args["branch"], args["strategy"]), ("branch_merge", _PARENT, "b", "merge"))


class ActivityTests(unittest.IsolatedAsyncioTestCase):
    async def test_register_failure_does_not_raise(self) -> None:
        proxy = MagicMock()
        proxy.subagent_activity_register = AsyncMock(side_effect=httpx.ConnectError("down"))
        proxy.subagent_activity_unregister = AsyncMock(side_effect=httpx.ConnectError("down"))
        with patch.object(delegate_branch, "_proxy", return_value=proxy):
            self.assertFalse(await delegate_branch.register_activity("w", _PARENT))
            await delegate_branch.unregister_activity("w")
        proxy.subagent_activity_register.assert_awaited_once_with(worker_id="w", thread_id=_PARENT)

    def test_auto_branch_name_is_stable(self) -> None:
        name = delegate_branch.auto_branch_name("call-1")
        self.assertTrue(name.startswith(dc.SUBAGENT_AUTO_BRANCH_PREFIX))
        self.assertEqual(name, delegate_branch.auto_branch_name("call-1"))
        self.assertEqual(len(name), len(dc.SUBAGENT_AUTO_BRANCH_PREFIX) + dc.SUBAGENT_AUTO_BRANCH_DIGEST_CHARS)

    def test_auto_branch_name_carries_issue_id(self) -> None:
        issue_id = "0A1B2C3D-4e5f-6789-abcd-ef0123456789"
        name = delegate_branch.auto_branch_name("call-1", issue_id)
        digest = delegate_branch.auto_branch_name("call-1")[len(dc.SUBAGENT_AUTO_BRANCH_PREFIX) :]
        self.assertEqual(name, f"{dc.ISSUE_BRANCH_PREFIX}0a1b2c3d-{digest}")
        # 不像任务 id 的值退回普通自动分支，免得造出宿主认不出的分支名。
        self.assertEqual(
            delegate_branch.auto_branch_name("call-1", "not-an-id"), delegate_branch.auto_branch_name("call-1")
        )
        self.assertEqual(delegate_branch.issue_branch_id("0a1b"), "")


class IntegrationCommitApprovalTests(unittest.TestCase):
    def test_only_commit_true_needs_approval_and_never_unattended(self) -> None:
        commit = {"action": dc.SUBAGENT_ACTION_INTEGRATION_APPLY, "commit": True}
        self.assertTrue(is_integration_commit(dc.SUBAGENT_TOOL_NAME, commit))
        self.assertFalse(is_integration_commit(dc.SUBAGENT_TOOL_NAME, {**commit, "commit": False}))
        self.assertFalse(is_integration_commit(dc.SUBAGENT_TOOL_NAME, {"action": "branch_merge", "commit": True}))
        self.assertTrue(integration_commit_needs_approval(dc.SUBAGENT_TOOL_NAME, commit, {}))
        self.assertFalse(integration_commit_needs_approval(dc.SUBAGENT_TOOL_NAME, commit, {META_UNATTENDED: True}))
        display = special_approval_display(dc.SUBAGENT_TOOL_NAME, commit)
        self.assertEqual(display["action_name"], INTEGRATION_COMMIT_ACTION_NAME)
        self.assertIsNone(special_approval_display(dc.SUBAGENT_TOOL_NAME, {"action": "run"}))


class BuilderPresetTests(unittest.TestCase):
    def test_builder_is_an_operable_document_preset_with_all_dialog_traits(self) -> None:
        spec = create_default_registry(research_tools=[], operator_tools=[]).get(SUBAGENT_BUILDER)
        self.assertIsNotNone(spec)
        self.assertEqual(spec.capability, dc.SUBAGENT_CAPABILITY_OPERABLE)
        self.assertEqual(spec.deliver, "document")
        self.assertTrue(spec.steerable and spec.dialog and spec.interactive)
        self.assertTrue(any(tool.name == "write_report" for tool in spec.tools or []))


if __name__ == "__main__":
    unittest.main()
