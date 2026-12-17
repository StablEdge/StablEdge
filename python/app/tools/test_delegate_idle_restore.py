"""空闲实例落库与重启后重建（方案 5e「空闲实例持久化」）。"""

from __future__ import annotations

import json
import unittest
from typing import Any
from unittest.mock import MagicMock, patch

from app.agent.prompts.definition_keys import FROM_USER
from app.agent.subagent_runtime import constants as sc
from app.agent.subagent_runtime import idle_store, registry, report_tool
from app.agent.subagent_runtime.report_tool import ReportDraft
from app.tools import delegate_dialog
from app.tools import delegate_idle_restore as idle_restore
from app.tools import test_delegate_dialog as base
from app.tools.delegate import create_subagent_tool
from app.tools.test_delegate_dialog import THREAD, _config


class FakeIdleHost:
    """``/secure/subagent-idle`` 的内存实现：按 (父对话, 实例线程) 存 payload；get 时像宿主一样按信封里的
    ``report_id`` 从「报告文件」（``reports``）读回全文。"""

    def __init__(self) -> None:
        self.rows: dict[tuple[str, str], dict[str, Any]] = {}
        self.reports: dict[tuple[str, str], str] = {}

    async def post(self, payload: dict[str, Any]) -> dict[str, Any]:
        # 与宿主一样过一遍 JSON，确认 payload 可序列化。
        payload = json.loads(json.dumps(payload, ensure_ascii=False))
        key = (payload["parent_thread_id"], payload.get("instance_thread_id", ""))
        action = payload["action"]
        if action == idle_store.ACTION_SAVE:
            self.rows[key] = payload
            return {"ok": True}
        if action == idle_store.ACTION_LIST:
            items = [
                {k: row[k] for k in ("instance_thread_id", "worker_ids", "idle_since_ms")}
                for (parent, _), row in self.rows.items()
                if parent == payload["parent_thread_id"]
            ]
            return {"ok": True, "instances": items}
        if action == idle_store.ACTION_GET:
            row = self.rows.get(key)
            if row is None:
                return {"ok": True, "instance": None}
            report_id = row["payload"].get(idle_store.REPORT_ID_KEY, "")
            content = self.reports.get((key[0], report_id))
            return {"ok": True, "instance": {**row, idle_store.REPORT_CONTENT_KEY: content}}
        return {"ok": True, "deleted": self.rows.pop(key, None) is not None}


class IdleRestoreTests(unittest.IsolatedAsyncioTestCase):
    # 只借夹具方法，不把基类导进本模块（否则 pytest 会在这里重跑一遍它的用例）。
    setUp = base.DelegateDialogTests.setUp
    _consume = base.DelegateDialogTests._consume
    _patches = base.DelegateDialogTests._patches
    _drain_jobs = base.DelegateDialogTests._drain_jobs

    def tearDown(self) -> None:
        base.DelegateDialogTests.tearDown(self)
        idle_restore.reset_for_tests()

    def _restart(self) -> None:
        """模拟应用重启：内存里的空闲实例与报告账本全丢，库还在。"""
        for parent, worker in list(report_tool._ledger):
            report_tool.pop_report_draft(parent, worker)
        registry.reset_for_tests()

    async def test_instance_survives_restart_and_resumes_by_any_round_worker_id(self) -> None:
        host = FakeIdleHost()
        p = self._patches()
        with p[0], p[1], p[2], p[3], p[4], p[5], patch.object(idle_store, "_post", new=host.post):
            tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
            await tool.ainvoke({"name": "talker", "task": "调研", "wait": True}, config=_config("w1"))
            self.assertEqual(len(host.rows), 1)
            row = next(iter(host.rows.values()))
            self.assertEqual(row["worker_ids"], ["w1"])
            self.assertEqual(row["payload"]["codec"], sc.SUBAGENT_IDLE_CODEC)
            self.assertEqual(idle_store.unpack(row["payload"])["spec_name"], "talker")
            report_tool._store_draft(THREAD, "w1", ReportDraft(path="r.md", content="第一轮报告\n"))
            host.reports[(THREAD, "w1")] = "第一轮报告\n"
            await idle_store.save(registry.find_idle(THREAD, "w1"))
            # 报告全文不进库，只留路径。
            stored = idle_store.unpack(next(iter(host.rows.values()))["payload"])
            self.assertEqual(stored["report"], {"path": "r.md"})

            self._restart()
            self.assertIsNone(registry.find_idle(THREAD, "w1"))
            await delegate_dialog.message(THREAD, "w1", "重启后追问", wait=True, meta=_config("w2")["metadata"])

            history = [message.content for message in self.states[1]["messages"]]
            self.assertIn("第一轮结论", history)
            self.assertIn("重启后追问", history[-1])
            self.assertEqual(self.states[1]["subagent_instance_id"], self.states[0]["subagent_instance_id"])
            # 重建时报告全文放回了账本，续跑的一轮接着同一份报告。
            self.assertEqual(report_tool.report_draft(THREAD, "w1").content, "第一轮报告\n")
            self.assertEqual(sorted(next(iter(host.rows.values()))["worker_ids"]), ["w1", "w2"])

            # 再重启一次，用户用第二轮的编号在标签页里续聊也找得到。
            self._restart()
            resumed = json.loads(await delegate_dialog.message(THREAD, "w2", "用户续聊", source=FROM_USER))
            self.assertEqual(resumed["outcome"], sc.OUTCOME_RESUMED)
            await self._drain_jobs()
        self.assertEqual(len(self.states), 3)

    async def test_forgotten_instance_is_deleted_and_unknown_is_unavailable(self) -> None:
        host = FakeIdleHost()
        p = self._patches()
        with p[0], p[1], p[2], p[3], p[4], p[5], patch.object(idle_store, "_post", new=host.post):
            tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
            await tool.ainvoke({"name": "talker", "task": "调研", "wait": True}, config=_config("w1"))
            idle = registry.find_idle(THREAD, "w1")
            registry.drop_instance(THREAD, idle.instance_thread_id)
            for task in list(idle_store._pending):
                await task
            self.assertEqual(host.rows, {})
            missing = json.loads(await delegate_dialog.message(THREAD, "w1", "追问", wait=True))
        self.assertEqual(missing["error"]["code"], sc.ERR_INSTANCE_UNAVAILABLE)

    async def test_expired_or_undecodable_rows_are_not_restored(self) -> None:
        host = FakeIdleHost()
        p = self._patches()
        with p[0], p[1], p[2], p[3], p[4], p[5], patch.object(idle_store, "_post", new=host.post):
            tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
            await tool.ainvoke({"name": "talker", "task": "调研", "wait": True}, config=_config("w1"))
            key = next(iter(host.rows))
            self._restart()
            host.rows[key]["idle_since_ms"] = 0
            self.assertFalse(await idle_store.ensure_loaded(THREAD, "w1"))
            host.rows[key]["idle_since_ms"] = 10**13
            payload = idle_store.unpack(host.rows[key]["payload"])
            host.rows[key]["payload"] = idle_store.pack({**payload, "spec_name": "deleted-preset"})
            self.assertFalse(await idle_store.ensure_loaded(THREAD, "w1"))
        # 预设已删、重建不了的行顺手删掉。
        self.assertEqual(host.rows, {})

    async def test_missing_report_file_restores_without_draft(self) -> None:
        host = FakeIdleHost()
        p = self._patches()
        with p[0], p[1], p[2], p[3], p[4], p[5], patch.object(idle_store, "_post", new=host.post):
            tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
            await tool.ainvoke({"name": "talker", "task": "调研", "wait": True}, config=_config("w1"))
            report_tool._store_draft(THREAD, "w1", ReportDraft(path="r.md", content="会被删掉的报告\n"))
            await idle_store.save(registry.find_idle(THREAD, "w1"))
            self._restart()
            self.assertTrue(await idle_store.ensure_loaded(THREAD, "w1"))
        self.assertIsNone(report_tool.report_draft(THREAD, "w1"))


class IdlePayloadEnvelopeTests(unittest.TestCase):
    def test_compresses_long_memory_and_roundtrips(self) -> None:
        memory = [{"role": "tool", "content": f"第 {i} 个文件的内容\n" * 40} for i in range(400)]
        payload = {"report_id": "w1", "final_state": {"messages": memory}}
        raw = len(json.dumps(payload, ensure_ascii=False).encode())
        packed = idle_store.pack(payload)
        self.assertEqual(packed["report_id"], "w1")
        self.assertLess(len(packed["data"]), raw // 5)
        self.assertEqual(idle_store.unpack(packed), payload)

    def test_unknown_or_corrupt_envelope_is_rejected(self) -> None:
        self.assertIsNone(idle_store.unpack({"final_state": {}}))
        self.assertIsNone(idle_store.unpack({"codec": sc.SUBAGENT_IDLE_CODEC, "data": "not-base64!!"}))

    def test_over_limit_after_compression_stays_in_memory(self) -> None:
        idle = registry.IdleInstance(
            parent_thread_id=THREAD,
            instance_thread_id="i",
            worker_id="w1",
            name="talker",
            title="t",
            dialog=True,
            interactive=False,
            template=object(),
            idle_since=0.0,
        )
        idle_store.set_codec(lambda _template: {"blob": "x"}, lambda _payload: None)
        try:
            with (
                patch.object(sc, "SUBAGENT_IDLE_PAYLOAD_MAX_BYTES", 1),
                patch.object(idle_store, "SUBAGENT_IDLE_PAYLOAD_MAX_BYTES", 1),
            ):
                self.assertIsNone(idle_store._encode(idle))
            self.assertIsNotNone(idle_store._encode(idle))
        finally:
            idle_store.reset_for_tests()


if __name__ == "__main__":
    unittest.main()
