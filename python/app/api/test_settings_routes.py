"""settings_routes general settings contract tests."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from pydantic import ValidationError

from app.api.settings_routes import (
    GeneralConfigUpdate,
    ModelConfigUpdate,
    ScopeUpdate,
    get_general,
    get_prompt_slot_baselines,
    push_scope,
    update_general,
    update_models,
)
from app.config import KB_DB_DIR_NAME, config, derive_kb_db_path, model_assignments
from app.general_settings_store import GENERAL_SETTINGS_FILENAME, apply_snapshot, snapshot_from_config


class GeneralSettingsRouteTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self._orig = snapshot_from_config()
        self._orig_user_root = config.user_root
        self._tmpdir = tempfile.TemporaryDirectory()
        config.user_root = self._tmpdir.name

    def tearDown(self) -> None:
        apply_snapshot(self._orig)
        config.user_root = self._orig_user_root
        self._tmpdir.cleanup()

    async def test_get_general_includes_safety_confirmation_default(self) -> None:
        config.agent_safety_confirmation_enabled = True
        resp = await get_general()
        self.assertTrue(resp.data.agent_safety_confirmation_enabled)

    async def test_update_general_persists_safety_confirmation(self) -> None:
        resp = await update_general(GeneralConfigUpdate(agent_safety_confirmation_enabled=False))
        self.assertFalse(resp.data.agent_safety_confirmation_enabled)
        self.assertFalse(config.agent_safety_confirmation_enabled)

        path = Path(self._tmpdir.name) / GENERAL_SETTINGS_FILENAME
        self.assertTrue(path.is_file())
        raw = json.loads(path.read_text(encoding="utf-8"))
        self.assertFalse(raw["agent_safety_confirmation_enabled"])

    async def test_update_general_persists_approval_timeout(self) -> None:
        resp = await update_general(GeneralConfigUpdate(approval_timeout_seconds=180))
        self.assertEqual(resp.data.approval_timeout_seconds, 180)
        self.assertEqual(config.approval_timeout_seconds, 180)

        path = Path(self._tmpdir.name) / GENERAL_SETTINGS_FILENAME
        raw = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(raw["approval_timeout_seconds"], 180)

    def test_general_config_rejects_invalid_approval_timeout(self) -> None:
        with self.assertRaises(ValidationError):
            GeneralConfigUpdate(approval_timeout_seconds=59)
        with self.assertRaises(ValidationError):
            GeneralConfigUpdate(approval_timeout_seconds=361)

    async def test_update_general_persists_granular_todos(self) -> None:
        resp = await update_general(GeneralConfigUpdate(lite_granular_todos_enabled=True))
        self.assertTrue(resp.data.lite_granular_todos_enabled)
        self.assertTrue(config.lite_granular_todos_enabled)

        path = Path(self._tmpdir.name) / GENERAL_SETTINGS_FILENAME
        raw = json.loads(path.read_text(encoding="utf-8"))
        self.assertTrue(raw["lite_granular_todos_enabled"])

    async def test_update_general_persists_prompt_cache_ttl(self) -> None:
        resp = await update_general(GeneralConfigUpdate(prompt_cache_ttl="5m"))
        self.assertEqual(resp.data.prompt_cache_ttl, "5m")
        self.assertEqual(config.prompt_cache_ttl, "5m")

        path = Path(self._tmpdir.name) / GENERAL_SETTINGS_FILENAME
        raw = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(raw["prompt_cache_ttl"], "5m")

    def test_general_config_rejects_invalid_prompt_cache_ttl(self) -> None:
        with self.assertRaises(ValidationError):
            GeneralConfigUpdate(prompt_cache_ttl="2h")

    async def test_update_general_persists_subagent_concurrency(self) -> None:
        resp = await update_general(GeneralConfigUpdate(subagent_max_concurrency=2))
        self.assertEqual(resp.data.subagent_max_concurrency, 2)
        raw = json.loads((Path(self._tmpdir.name) / GENERAL_SETTINGS_FILENAME).read_text(encoding="utf-8"))
        self.assertEqual(raw["subagent_max_concurrency"], 2)
        for invalid in (0, 7):
            with self.assertRaises(ValidationError):
                GeneralConfigUpdate(subagent_max_concurrency=invalid)

    async def test_update_general_normalizes_shadow_excludes(self) -> None:
        resp = await update_general(GeneralConfigUpdate(subagent_shadow_excludes=[" secret/ ", "", "secret/"]))
        self.assertEqual(resp.data.subagent_shadow_excludes, ["secret/"])
        raw = json.loads((Path(self._tmpdir.name) / GENERAL_SETTINGS_FILENAME).read_text(encoding="utf-8"))
        self.assertEqual(raw["subagent_shadow_excludes"], ["secret/"])

    async def test_update_general_without_user_root_errors(self) -> None:
        config.user_root = ""
        resp = await update_general(GeneralConfigUpdate(agent_safety_confirmation_enabled=False))
        self.assertFalse(resp.success)
        self.assertIn("SCOPE_NOT_PUSHED", resp.error)

    async def test_failed_persist_rolls_back_in_memory_gate(self) -> None:
        """落盘失败不得留下半生效状态。

        回归背景：旧实现先改内存再尝试落盘，scope 未推送时返回错误但内存已被改。
        于是 UI 仍显示"安全确认已开启"，而本进程实际已经不再弹确认卡——一个只在
        日志里可见的安全门禁降级。
        """
        config.user_root = ""
        config.agent_safety_confirmation_enabled = True
        config.harness_enabled = True
        config.lite_granular_todos_enabled = False

        resp = await update_general(
            GeneralConfigUpdate(
                agent_safety_confirmation_enabled=False,
                harness_enabled=False,
                lite_granular_todos_enabled=True,
            )
        )

        self.assertFalse(resp.success)
        self.assertTrue(config.agent_safety_confirmation_enabled)
        self.assertTrue(config.harness_enabled)
        self.assertFalse(config.lite_granular_todos_enabled)

    async def test_scope_push_reloads_persisted_general_settings(self) -> None:
        config.agent_safety_confirmation_enabled = False
        await update_general(GeneralConfigUpdate(agent_safety_confirmation_enabled=False))

        # Simulate restart: defaults + empty memory, then Host re-pushes scope.
        config.agent_safety_confirmation_enabled = True
        config.user_root = ""
        await push_scope(ScopeUpdate(user_root=self._tmpdir.name))
        self.assertEqual(config.user_root, self._tmpdir.name)
        self.assertFalse(config.agent_safety_confirmation_enabled)


class KbDbPathDerivationTests(unittest.IsolatedAsyncioTestCase):
    """`kb_db_path` 必须随 scope 推送自动就位。

    回归背景：`kb_db_path` 的历史唯一入口 `PUT /settings/knowledge` 从来没有
    调用方，于是它恒为空串，`/api/v1/kb/*` 全部被 `require_scope` 拦成
    `SCOPE_NOT_PUSHED`——本地知识库的树/搜索/上传从未工作过，且前端空 catch
    把它显示成"知识库为空"。这几条测试锁住"推 KB 目录即得 LanceDB 目录"。
    """

    def setUp(self) -> None:
        self._orig_kb_path = config.knowledge_base_path
        self._orig_kb_db_path = config.kb_db_path

    def tearDown(self) -> None:
        config.knowledge_base_path = self._orig_kb_path
        config.kb_db_path = self._orig_kb_db_path

    def test_derive_appends_lancedb_dir(self) -> None:
        self.assertEqual(
            derive_kb_db_path(str(Path("/tmp/kb"))),
            str(Path("/tmp/kb") / KB_DB_DIR_NAME),
        )

    def test_derive_keeps_empty_for_unconfigured_kb(self) -> None:
        # 空串不能变成相对路径 `.lancedb`，否则 LanceDB 会落到 sidecar 的
        # 进程 cwd —— 正是 scope_guard 要挡住的静默错路径。
        self.assertEqual(derive_kb_db_path(""), "")
        self.assertEqual(derive_kb_db_path("   "), "")

    async def test_scope_push_derives_kb_db_path(self) -> None:
        config.kb_db_path = ""
        kb_path = str(Path(tempfile.gettempdir()) / "kb-scope-push")
        await push_scope(ScopeUpdate(knowledge_base_path=kb_path))
        self.assertEqual(config.kb_db_path, str(Path(kb_path) / KB_DB_DIR_NAME))

    async def test_scope_push_without_kb_path_leaves_kb_db_path_untouched(self) -> None:
        config.kb_db_path = "sentinel"
        await push_scope(ScopeUpdate(user_root=tempfile.gettempdir()))
        self.assertEqual(config.kb_db_path, "sentinel")


class PromptSlotBaselineTests(unittest.IsolatedAsyncioTestCase):
    """设置页的基底：企业模板或内置默认的原文，不带用户追加内容。

    前端只用它回答"你的补充会附加在哪一层之后"。跟着用户追加走的话这句说明就成了
    自指，而且用户看不出基底到底是企业模板还是内置默认。
    """

    def setUp(self) -> None:
        self._orig_overrides = config.prompt_overrides

    def tearDown(self) -> None:
        config.prompt_overrides = self._orig_overrides

    async def test_covers_every_editable_pipeline_with_builtin_content(self) -> None:
        from app.agent.prompts.modes import builtin_role_prompt
        from app.agent.prompts.resolver import EDITABLE_PIPELINES

        resp = await get_prompt_slot_baselines()
        slots = {item.pipeline: item for item in resp.data.slots}

        self.assertEqual(set(slots), set(EDITABLE_PIPELINES))
        for pipeline, item in slots.items():
            self.assertEqual(item.slot, "role")
            self.assertEqual(item.source, "builtin")
            self.assertEqual(item.content, builtin_role_prompt(pipeline))

    async def test_preview_is_much_longer_than_the_editable_slot(self) -> None:
        """预览必须包含 role 之外的段落。

        回归背景：设置页只显示 role slot（agent 约 450 字符）时，用户会以为数千字的
        提示词被截断了——真相是安全内核、Shell/文件规则等段落不可编辑、不在 slot 里。
        """
        from app.agent.prompts.core import SAFETY_GUARD

        resp = await get_prompt_slot_baselines()
        preview = {item.pipeline: item for item in resp.data.previews}
        role = {item.pipeline: item for item in resp.data.slots}

        self.assertEqual(set(preview), set(role))
        for pipeline, item in preview.items():
            self.assertEqual(item.chars, len(item.content))
            self.assertIn(SAFETY_GUARD, item.content)
            self.assertIn(role[pipeline].content, item.content)

        # agent 管线的不可编辑段落（shell / 文件规则）占了绝大部分长度。
        self.assertGreater(preview["agent"].chars, len(role["agent"].content) * 4)

    async def test_preview_appends_user_addition_after_the_base(self) -> None:
        """预览要证明追加语义：基底整段保留，用户内容排在它之后。"""
        from app.agent.prompts.modes import builtin_role_prompt

        config.prompt_overrides = [
            {
                "schema_version": 1,
                "pipeline": "agent",
                "slot": "role",
                "content": "我自己的角色声明",
                "enabled": True,
                "updated_at": 1,
            }
        ]

        resp = await get_prompt_slot_baselines()
        agent = next(item for item in resp.data.previews if item.pipeline == "agent")

        base = builtin_role_prompt("agent")
        self.assertIn(base, agent.content)
        self.assertIn("我自己的角色声明", agent.content)
        self.assertLess(agent.content.index(base), agent.content.index("我自己的角色声明"))

    async def test_user_addition_does_not_shadow_the_baseline(self) -> None:
        from app.agent.prompts.modes import builtin_role_prompt

        config.prompt_overrides = [
            {
                "schema_version": 1,
                "pipeline": "agent",
                "slot": "role",
                "content": "my own role",
                "enabled": True,
                "updated_at": 1,
            }
        ]

        resp = await get_prompt_slot_baselines()
        agent = next(item for item in resp.data.slots if item.pipeline == "agent")

        self.assertEqual(agent.source, "builtin")
        self.assertEqual(agent.content, builtin_role_prompt("agent"))


class ModelAssignmentPatchTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self._original = model_assignments.get_snapshot()
        model_assignments.clear()

    def tearDown(self) -> None:
        model_assignments.clear()
        for key, value in self._original.items():
            model_assignments.set(key, value)

    async def test_omitted_fields_are_preserved(self) -> None:
        model_assignments.set("agent", "model-a")
        model_assignments.set("planner", "model-p")
        with patch(
            "app.api.settings_routes._fetch_valid_model_keys",
            new=AsyncMock(return_value={"model-a", "model-p", "model-c"}),
        ):
            response = await update_models(ModelConfigUpdate(critic="model-c"))

        self.assertTrue(response.success)
        self.assertEqual(
            model_assignments.to_dict(),
            {"agent": "model-a", "planner": "model-p", "critic": "model-c"},
        )
        self.assertEqual(response.data.agent, "model-a")
        self.assertEqual(response.data.planner, "model-p")

    async def test_explicit_null_removes_slot_and_response_reflects_clear(self) -> None:
        model_assignments.set("agent", "model-a")
        model_assignments.set("planner", "model-p")
        fetch_catalog = AsyncMock(return_value=set())
        with patch("app.api.settings_routes._fetch_valid_model_keys", new=fetch_catalog):
            response = await update_models(ModelConfigUpdate(planner=None))

        self.assertTrue(response.success)
        self.assertEqual(model_assignments.to_dict(), {"agent": "model-a"})
        self.assertIsNone(response.data.planner)
        self.assertEqual(response.data.agent, "model-a")
        fetch_catalog.assert_not_awaited()

    async def test_empty_and_auto_are_rejected_without_mutation(self) -> None:
        model_assignments.set("agent", "model-a")
        for value in ("", "auto"):
            with self.subTest(value=value):
                with patch(
                    "app.api.settings_routes._fetch_valid_model_keys",
                    new=AsyncMock(return_value={"model-a"}),
                ):
                    response = await update_models(ModelConfigUpdate(planner=value))
                self.assertFalse(response.success)
                self.assertEqual(model_assignments.to_dict(), {"agent": "model-a"})

    async def test_empty_catalog_rejects_setting_without_partial_clear(self) -> None:
        model_assignments.set("agent", "model-a")
        model_assignments.set("planner", "model-p")
        with patch(
            "app.api.settings_routes._fetch_valid_model_keys",
            new=AsyncMock(return_value=set()),
        ):
            response = await update_models(
                ModelConfigUpdate(planner=None, critic="model-c"),
            )

        self.assertFalse(response.success)
        self.assertEqual(response.code, "MODEL_POLICY_UNAVAILABLE")
        self.assertTrue(response.retryable)
        self.assertEqual(
            model_assignments.to_dict(),
            {"agent": "model-a", "planner": "model-p"},
        )

    async def test_concrete_model_still_requires_catalog_membership(self) -> None:
        model_assignments.set("agent", "model-a")
        with patch(
            "app.api.settings_routes._fetch_valid_model_keys",
            new=AsyncMock(return_value={"model-a"}),
        ):
            response = await update_models(ModelConfigUpdate(agent="model-disabled"))

        self.assertFalse(response.success)
        self.assertEqual(model_assignments.to_dict(), {"agent": "model-a"})


if __name__ == "__main__":
    unittest.main()
