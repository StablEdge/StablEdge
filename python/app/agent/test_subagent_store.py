"""SubagentStore 的租约归属：run_id 带本进程 epoch，每次请求都带 owner_epoch，宿主据此释放旧进程的租约。"""

from __future__ import annotations

import unittest
from typing import Any

from app.agent import subagent_store as store_module
from app.agent.subagent_store import PROCESS_EPOCH, RUN_OWNER_SEPARATOR, SubagentStore, owned_run_id


class _FakeProxy:
    def __init__(self) -> None:
        self.payloads: list[dict[str, Any]] = []

    async def subagent_state(self, payload: dict[str, Any]) -> dict[str, Any]:
        self.payloads.append(payload)
        return {"instance": {}, "instances": []}


def _store() -> tuple[SubagentStore, _FakeProxy]:
    store = SubagentStore.__new__(SubagentStore)
    proxy = _FakeProxy()
    store._proxy = proxy  # type: ignore[assignment]
    return store, proxy


class SubagentStoreOwnerTests(unittest.IsolatedAsyncioTestCase):
    async def test_every_action_carries_process_epoch(self) -> None:
        store, proxy = _store()
        common = {"parent_thread_id": "p", "instance_id": "i"}
        await store.list("p")
        await store.acquire(
            **common,
            agent_name="operator",
            capability="operable",
            child_thread_id="c",
            run_id="w1",
            model_key="m",
            rules_fingerprint="r",
        )
        await store.commit(
            **common,
            run_id="w1",
            expected_revision=0,
            state={},
            routing={},
            model_key="m",
            rules_fingerprint="r",
        )
        await store.release(**common, run_id="w1")
        await store.reset(**common)
        self.assertEqual([p["action"] for p in proxy.payloads], ["list", "acquire", "commit", "release", "reset"])
        self.assertTrue(all(p["owner_epoch"] == PROCESS_EPOCH for p in proxy.payloads))
        # acquire / commit / release 用同一个带 epoch 的 run_id，宿主的 CAS 才对得上。
        run_ids = {p["run_id"] for p in proxy.payloads if "run_id" in p}
        self.assertEqual(run_ids, {f"{PROCESS_EPOCH}{RUN_OWNER_SEPARATOR}w1"})

    def test_owned_run_id_fits_host_limit(self) -> None:
        # 宿主限制 run_id ≤ 160；worker_id 是 tool_call_id（几十个字符）。
        self.assertLessEqual(len(owned_run_id("toolu_" + "x" * 64)), 160)

    def test_epoch_is_fixed_for_the_process(self) -> None:
        self.assertEqual(store_module.PROCESS_EPOCH, PROCESS_EPOCH)
        self.assertTrue(PROCESS_EPOCH)
        self.assertNotIn(RUN_OWNER_SEPARATOR, PROCESS_EPOCH)


if __name__ == "__main__":
    unittest.main()
