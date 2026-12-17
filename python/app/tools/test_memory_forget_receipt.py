"""forget 回执：宿主回填的档位要带给前端卡片，未找到不能误报成已删除。"""

from __future__ import annotations

import json
import unittest
from unittest.mock import AsyncMock, patch

from app.agent.services.memory_approval import MEMORY_APPROVAL_METADATA_KEY, build_memory_attestation
from app.tools.memory_tools import memory

_FORGET_INPUT = {"action": "forget", "memory_id": "mem-1", "expected_revision": 2}
_FORGOTTEN = "Memory forgotten."


def _approved_config() -> dict:
    attestation = build_memory_attestation(
        approval_id="thread-1:memory:test",
        decision_source="user",
        tool_name="memory",
        tool_input=_FORGET_INPUT,
        parent_thread_id="thread-1",
        tool_call_id="test",
    )
    return {
        "configurable": {"thread_id": "thread-1"},
        "metadata": {MEMORY_APPROVAL_METADATA_KEY: attestation.to_dict()},
    }


class MemoryForgetReceiptTests(unittest.IsolatedAsyncioTestCase):
    async def _forget(self, response: dict) -> str:
        with patch("app.tools.memory_tools._proxy") as factory:
            factory.return_value.memory_forget = AsyncMock(return_value=response)
            return await memory.ainvoke(_FORGET_INPUT, config=_approved_config())

    async def test_receipt_carries_host_tier(self) -> None:
        entry = {"id": "mem-1", "scope": "project", "kind": "deep", "title": "合并规则"}
        result = await self._forget({"success": True, "revision": 3, "entry": entry})
        self.assertTrue(result.startswith(_FORGOTTEN))
        self.assertEqual(json.loads(result[len(_FORGOTTEN) :]), entry)

    async def test_old_host_without_entry_keeps_plain_receipt(self) -> None:
        self.assertEqual(await self._forget({"success": True, "revision": 3}), _FORGOTTEN)

    async def test_not_found_is_not_reported_as_forgotten(self) -> None:
        result = await self._forget({"success": False, "revision": 2})
        self.assertEqual(result, "Memory entry not found.")
