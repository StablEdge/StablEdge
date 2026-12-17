"""子代理实例登记：预留空窗、映射清理与回收钩子（方案 §2.5）。"""

from __future__ import annotations

import time
import unittest
from unittest.mock import AsyncMock, MagicMock

from app.agent.subagent_runtime import registry
from app.agent.subagent_runtime.constants import IDLE_INSTANCE_TTL_SECONDS
from app.agent.subagent_runtime.registry import IdleInstance, LiveRun

THREAD = "thread-registry"
INSTANCE = "subagent-inst"


def _live(worker_id: str) -> LiveRun:
    return LiveRun(THREAD, worker_id, INSTANCE, "researcher", "调研", True, True, AsyncMock())


def _idle(worker_id: str, *, idle_since: float | None = None) -> IdleInstance:
    template = MagicMock(report_key="")
    idle = IdleInstance(THREAD, INSTANCE, worker_id, "researcher", "调研", True, True, template)
    if idle_since is not None:
        idle.idle_since = idle_since
    return idle


class RegistryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        registry.reset_for_tests()

    def tearDown(self) -> None:
        registry.reset_for_tests()

    async def test_reservation_keeps_first_worker_mapping_across_prune(self) -> None:
        registry.park(_idle("w1"))
        self.assertIsNotNone(registry.take_idle(THREAD, "w1"))
        self.assertTrue(registry.reserved(THREAD, "w1"))
        registry.open_run(_live("w2"))
        registry.close_run(THREAD, "w2", reserve=True)
        # 别的实例交付会触发全局清扫：空窗期内不能丢掉首轮 worker_id 的映射。
        registry.find_idle(THREAD, "other")
        self.assertTrue(registry.reserved(THREAD, "w1"))
        registry.park(_idle("w2"))
        self.assertFalse(registry.reserved(THREAD, "w1"))
        self.assertIsNotNone(registry.find_idle(THREAD, "w1"))
        self.assertTrue(registry.settle(THREAD, INSTANCE))

    async def test_settle_without_park_drops_mappings(self) -> None:
        registry.open_run(_live("w1"))
        registry.close_run(THREAD, "w1", reserve=True)
        self.assertFalse(registry.settle(THREAD, INSTANCE))
        self.assertFalse(registry.reserved(THREAD, "w1"))
        self.assertEqual(registry._worker_instance, {})

    async def test_expired_instance_runs_forget_hooks(self) -> None:
        seen: list[str] = []
        registry.add_forget_hook(lambda idle: seen.append(idle.worker_id))
        try:
            registry.park(_idle("w1", idle_since=time.time() - IDLE_INSTANCE_TTL_SECONDS - 1))
            self.assertIsNone(registry.find_idle(THREAD, "w1"))
            self.assertEqual(seen, ["w1"])
            self.assertEqual(registry._worker_instance, {})
        finally:
            registry._forget_hooks.pop()


if __name__ == "__main__":
    unittest.main()
