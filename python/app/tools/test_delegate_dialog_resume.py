"""续跑的一轮：失败时报告回滚，开跑前按当前设置刷新模型与标题。"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from app.agent.model_slots import SLOT_SUBAGENT
from app.agent.prompts.definition_keys import FROM_USER
from app.agent.subagent_runtime import registry, report_tool
from app.agent.subagent_runtime.constants import REPORT_MODE_REPLACE
from app.agent.subagent_runtime.report_tool import ReportDraft
from app.tools import delegate_dialog
from app.tools.delegate import create_subagent_tool
from app.tools.test_delegate_dialog import MODEL_CONFIG, THREAD, DelegateDialogTests, _config


class ResumeRefreshTests(unittest.IsolatedAsyncioTestCase):
    setUp = DelegateDialogTests.setUp
    tearDown = DelegateDialogTests.tearDown
    _consume = DelegateDialogTests._consume
    _patches = DelegateDialogTests._patches
    _drain_jobs = DelegateDialogTests._drain_jobs

    async def _first_round(self) -> None:
        tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
        await tool.ainvoke({"name": "talker", "task": "调研", "wait": True}, config=_config("w1"))

    async def test_failed_resume_rolls_report_back_to_snapshot(self) -> None:
        async def writes_then_fails(*_args, **_kwargs):
            report_tool._store_draft(THREAD, "w1", ReportDraft(path="r.md", content="旧报告\n新的半段\n"))
            raise RuntimeError("boom")

        proxy = MagicMock()
        proxy.subagent_report_write = AsyncMock(return_value={})
        p = self._patches()
        with p[0], p[1], p[2], p[3], p[4], p[5], patch.object(report_tool, "_proxy", return_value=proxy):
            await self._first_round()
            report_tool._store_draft(THREAD, "w1", ReportDraft(path="r.md", content="旧报告\n"))
            with patch("app.tools.delegate_run.consume_subagent_events", new=writes_then_fails):
                await delegate_dialog.message(THREAD, "w1", "追问", wait=True)
        proxy.subagent_report_write.assert_awaited_once_with(
            thread_id=THREAD, worker_id="w1", content="旧报告\n", mode=REPORT_MODE_REPLACE
        )
        self.assertEqual(report_tool.report_draft(THREAD, "w1").content, "旧报告\n")
        self.assertIsNotNone(registry.find_idle(THREAD, "w1"))
        report_tool.pop_report_draft(THREAD, "w1")

    async def test_untouched_or_missing_report_is_not_rewritten(self) -> None:
        proxy = MagicMock()
        proxy.subagent_report_write = AsyncMock()
        snapshot = ReportDraft(path="r.md", content="同一份\n")
        with patch.object(report_tool, "_proxy", return_value=proxy):
            self.assertFalse(await report_tool.restore_report(THREAD, "none", None))
            report_tool._store_draft(THREAD, "same", snapshot)
            self.assertFalse(await report_tool.restore_report(THREAD, "same", snapshot))
        proxy.subagent_report_write.assert_not_awaited()
        report_tool.pop_report_draft(THREAD, "same")

    async def test_report_written_only_by_failed_round_is_deleted(self) -> None:
        proxy = MagicMock()
        proxy.subagent_report_delete = AsyncMock(return_value=True)
        proxy.subagent_report_write = AsyncMock()
        report_tool._store_draft(THREAD, "fresh", ReportDraft(path="r.md", content="半截\n"))
        with patch.object(report_tool, "_proxy", return_value=proxy):
            self.assertTrue(await report_tool.restore_report(THREAD, "fresh", None))
        proxy.subagent_report_delete.assert_awaited_once_with(thread_id=THREAD, worker_id="fresh")
        proxy.subagent_report_write.assert_not_awaited()
        self.assertIsNone(report_tool.report_draft(THREAD, "fresh"))

    async def test_failed_delete_keeps_ledger_in_sync_with_disk(self) -> None:
        proxy = MagicMock()
        proxy.subagent_report_delete = AsyncMock(side_effect=RuntimeError("gateway down"))
        report_tool._store_draft(THREAD, "stuck", ReportDraft(path="r.md", content="半截\n"))
        with patch.object(report_tool, "_proxy", return_value=proxy):
            self.assertFalse(await report_tool.restore_report(THREAD, "stuck", None))
        self.assertEqual(report_tool.report_draft(THREAD, "stuck").content, "半截\n")
        report_tool.pop_report_draft(THREAD, "stuck")

    async def test_main_resume_uses_current_model_slot_and_new_title(self) -> None:
        p = self._patches()
        vision = AsyncMock(return_value=True)
        with p[0], p[1], p[2], p[3], p[4], p[5], patch.object(delegate_dialog, "_resolve_subagent_vision", vision):
            await self._first_round()
            config = _config("w2")
            config["metadata"]["model_config"] = {**MODEL_CONFIG, SLOT_SUBAGENT: "anthropic/sub-new"}
            await delegate_dialog.message(THREAD, "w1", "换个角度再查", wait=True, meta=config["metadata"])
        template = registry.find_idle(THREAD, "w1").template
        self.assertEqual(template.sub_model, "anthropic/sub-new")
        self.assertTrue(template.sub_supports_vision)
        # 追问沿用原标题加「· 追问」（mac 分支：唤醒标题保持单行、可被前端解析）。
        self.assertTrue(template.display_title.endswith(" · 追问"))

    async def test_user_resume_uses_settings_snapshot_model(self) -> None:
        p = self._patches()
        snapshot = {SLOT_SUBAGENT: "openai/user-pick"}
        with (
            p[0],
            p[1],
            p[2],
            p[3],
            p[4],
            p[5],
            patch.object(delegate_dialog, "_resolve_subagent_vision", AsyncMock(return_value=False)),
            patch.object(delegate_dialog.model_assignments, "get_snapshot", return_value=snapshot),
        ):
            await self._first_round()
            await delegate_dialog.message(THREAD, "w1", "用户追问", source=FROM_USER)
            await self._drain_jobs()
        self.assertEqual(registry.find_idle(THREAD, "w1").template.sub_model, "openai/user-pick")


if __name__ == "__main__":
    unittest.main()
