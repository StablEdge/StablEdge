"""delegate_stream：没执行的调用转出的 worker_tool_result 带 ``executed: False``，执行过的不带。

子代理面板与主线程同走 buildRenderTurns，结果段 ``metadata.executed`` 为 False 时卡片显示「未执行」；
执行过的结果（on_tool_end / on_tool_error）payload 必须与以前逐字节一致，不能多出这个键。
"""

from __future__ import annotations

import unittest

from app.agent.constants import CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT, CUSTOM_EVENT_WORKER_TOOL_RESULT
from app.agent.eventbus.testing import LcReplayMixin
from app.api.agent.tool_result_frame import TOOL_RESULT_EXECUTED_FIELD
from app.tools.delegate_stream import consume_subagent_events

_EXECUTED_PAYLOAD_KEYS = {"worker_id", "tool", "call_id", "output"}


class _FakeSubGraph(LcReplayMixin):
    def __init__(self, events: list[dict]) -> None:
        self._events = events

    async def astream_events(self, initial_state, config=None, version="v2"):
        for event in self._events:
            yield event


class _EmitRecorder:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []

    async def __call__(self, name: str, data: dict) -> None:
        self.calls.append((name, data))


async def _results(events: list[dict]) -> list[dict]:
    emit = _EmitRecorder()
    await consume_subagent_events(_FakeSubGraph(events), {}, {}, worker_id="w1", emit=emit)
    return [data for name, data in emit.calls if name == CUSTOM_EVENT_WORKER_TOOL_RESULT]


class UnexecutedWorkerToolResultTests(unittest.IsolatedAsyncioTestCase):
    async def test_unexecuted_result_carries_executed_false(self) -> None:
        results = await _results(
            [
                {
                    "event": "on_custom_event",
                    "name": CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT,
                    "run_id": "run-x",
                    "data": {"tool": "terminal", "call_id": "c9", "output": "BLOCKED: not executed"},
                }
            ]
        )

        self.assertEqual(len(results), 1)
        self.assertEqual(TOOL_RESULT_EXECUTED_FIELD, "executed")
        self.assertIs(results[0][TOOL_RESULT_EXECUTED_FIELD], False)
        self.assertEqual(results[0]["call_id"], "c9")

    async def test_tool_end_payload_has_no_executed_key(self) -> None:
        results = await _results(
            [
                {
                    "event": "on_tool_end",
                    "name": "browser_open",
                    "run_id": "run-1",
                    "metadata": {"tool_call_id": "c1"},
                    "data": {"output": "页面已打开"},
                }
            ]
        )

        self.assertEqual(len(results), 1)
        self.assertNotIn(TOOL_RESULT_EXECUTED_FIELD, results[0])
        self.assertEqual(set(results[0]), _EXECUTED_PAYLOAD_KEYS)

    async def test_tool_error_payload_has_no_executed_key(self) -> None:
        results = await _results(
            [
                {
                    "event": "on_tool_error",
                    "name": "plugin_pack",
                    "run_id": "run-2",
                    "metadata": {"tool_call_id": "c2"},
                    "data": {"error": RuntimeError("400 Bad Request")},
                }
            ]
        )

        self.assertEqual(len(results), 1)
        self.assertNotIn(TOOL_RESULT_EXECUTED_FIELD, results[0])
        self.assertEqual(set(results[0]), _EXECUTED_PAYLOAD_KEYS)


if __name__ == "__main__":
    unittest.main()
