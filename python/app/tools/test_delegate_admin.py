"""delegate_admin（list / reset）与最终答案提取的单测。"""

from __future__ import annotations

import json
import unittest
from unittest.mock import AsyncMock, MagicMock

from app.primitives.messages import AIMessage
from app.tools import delegate_admin
from app.tools.delegate_constants import SUBAGENT_ACTION_LIST, SUBAGENT_ACTION_RESET
from app.tools.delegate_result import final_subagent_answer
from app.tools.report_tool import REPORT_RESULT_TOOL_NAME


class SubagentAdminTests(unittest.IsolatedAsyncioTestCase):
    async def test_list_returns_instances(self) -> None:
        store = MagicMock(list=AsyncMock(return_value=[{"instance_id": "a"}]))
        payload = json.loads(await delegate_admin.list_instances(store, "parent"))
        self.assertEqual(payload["action"], SUBAGENT_ACTION_LIST)
        self.assertEqual(payload["instances"], [{"instance_id": "a"}])
        store.list.assert_awaited_once_with("parent")

    async def test_list_store_failure_is_structured(self) -> None:
        store = MagicMock(list=AsyncMock(side_effect=RuntimeError("db down")))
        payload = json.loads(await delegate_admin.list_instances(store, "parent"))
        self.assertEqual(payload["error"]["code"], "instance_store_failed")
        self.assertEqual(payload["error"]["message"], "db down")

    async def test_reset_echoes_instance(self) -> None:
        store = MagicMock(reset=AsyncMock(return_value={"revision": 0}))
        payload = json.loads(
            await delegate_admin.reset_instance(store, parent_thread_id="p", name="operator", instance_id="fix")
        )
        self.assertEqual(payload["action"], SUBAGENT_ACTION_RESET)
        self.assertEqual((payload["name"], payload["instance_id"]), ("operator", "fix"))
        store.reset.assert_awaited_once_with(parent_thread_id="p", instance_id="fix")

    async def test_reset_failure_is_structured(self) -> None:
        store = MagicMock(reset=AsyncMock(side_effect=KeyError("fix")))
        payload = json.loads(
            await delegate_admin.reset_instance(store, parent_thread_id="p", name="operator", instance_id="fix")
        )
        self.assertEqual(payload["error"]["code"], "instance_reset_failed")


class FinalSubagentAnswerTests(unittest.TestCase):
    def test_prefers_report_result(self) -> None:
        report = AIMessage(
            content="",
            tool_calls=[{"name": REPORT_RESULT_TOOL_NAME, "args": {"conclusion": "结论"}, "id": "r1"}],
        )
        answer = final_subagent_answer([report, AIMessage(content="谢谢")])
        self.assertIn("结论", answer)
        self.assertNotIn("谢谢", answer)

    def test_falls_back_to_last_message_and_stringifies(self) -> None:
        self.assertEqual(final_subagent_answer([AIMessage(content="完成")]), "完成")
        blocks = [{"type": "text", "text": "x"}]
        self.assertEqual(final_subagent_answer([AIMessage(content=blocks)]), str(blocks))

    def test_empty_messages_yield_empty_answer(self) -> None:
        self.assertEqual(final_subagent_answer([]), "")


if __name__ == "__main__":
    unittest.main()
