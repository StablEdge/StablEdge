"""SSE 常量与 `sse_frame` 帧序列化锁值。

`agent_stream` wire shape 在 `docs/events.md` 与前端 `agentStreamHandler` 都
有依赖，本套用例护住三件事：

1. SSE 事件常量值锁定（不允许 typo / 改名）；
2. `sse_frame` 输出格式恒为 `data: {...}\\n\\n`；
3. `type` 字段始终在序列化字典最前；非 ASCII 字符不被转义（与桌面端解析一致）。
"""

from __future__ import annotations

import json
import unittest

from app.agent.generated_midround_delivery import MidRoundDeliveryEvent
from app.api.agent.sse import REASON_ABORTED, SSE, sse_frame


class SseConstantValuesTest(unittest.TestCase):
    """全部事件类型字面量的锁值。新增事件请在本测试 + `docs/events.md` 同步登记。"""

    def test_plan_lifecycle(self) -> None:
        self.assertEqual(SSE.PLAN_START, "plan_start")
        self.assertEqual(SSE.PLAN_DONE, "plan_done")
        self.assertEqual(SSE.TODO_DELTA, "todo_delta")
        self.assertEqual(SSE.AWAIT_USER_CONFIRM, "await_user_confirm")
        self.assertEqual(SSE.PLAN_EXECUTE_STARTED, "plan_execute_started")

    def test_node_status(self) -> None:
        self.assertEqual(SSE.STATUS, "status")
        self.assertEqual(SSE.NODE_START, "node_start")
        self.assertEqual(SSE.NODE_END, "node_end")

    def test_model_stream(self) -> None:
        self.assertEqual(SSE.THINKING, "thinking")
        self.assertEqual(SSE.TOKEN, "token")
        self.assertEqual(SSE.TOOL_DELTA, "tool_delta")

    def test_tool_calls(self) -> None:
        self.assertEqual(SSE.TOOL_START, "tool_start")
        self.assertEqual(SSE.TOOL_RESULT, "tool_result")
        self.assertEqual(SSE.FILE_OUTPUT, "file_output")

    def test_workers(self) -> None:
        self.assertEqual(SSE.WORKER_SPAWNED, "worker_spawned")
        self.assertEqual(SSE.WORKER_DONE, "worker_done")

    def test_user_steer(self) -> None:
        self.assertEqual(SSE.USER_STEER_APPLIED, "user_steer_applied")

    def test_midround_delivery(self) -> None:
        self.assertEqual(SSE.MIDROUND_DELIVERY_APPLIED, "midround_delivery_applied")
        # sse.py 必须写字面量（check-structure 按字面量对账 events.md），这里锁定它与协议生成物同值。
        self.assertEqual(SSE.MIDROUND_DELIVERY_APPLIED, MidRoundDeliveryEvent.MIDROUND_DELIVERY_APPLIED.value)

    def test_hitl(self) -> None:
        self.assertEqual(SSE.TOOL_PERMISSION_REQUEST, "tool_permission_request")
        self.assertEqual(SSE.TODO_UPDATE, "todo_update")
        self.assertEqual(SSE.ASK_USER_QUESTION, "ask_user_question")

    def test_output_limit(self) -> None:
        self.assertEqual(SSE.OUTPUT_LIMIT_REACHED, "output_limit_reached")

    def test_terminal(self) -> None:
        self.assertEqual(SSE.DONE, "done")
        self.assertEqual(SSE.ERROR, "error")
        self.assertEqual(REASON_ABORTED, "aborted")


class SseFrameWireShapeTest(unittest.TestCase):
    def test_frame_starts_with_data_prefix_and_blank_line(self) -> None:
        frame = sse_frame(SSE.DONE)
        self.assertTrue(frame.startswith("data: "))
        self.assertTrue(frame.endswith("\n\n"))

    def test_type_field_serializes_first(self) -> None:
        frame = sse_frame(SSE.PLAN_DONE, plan={"plan_id": "p1"})
        body = frame[len("data: ") :].strip()
        # 不解析 JSON 直接看 raw bytes，确认 `"type":` 出现在最前。
        self.assertTrue(body.startswith('{"type": "plan_done"'))
        payload = json.loads(body)
        self.assertEqual(payload["type"], "plan_done")
        self.assertEqual(payload["plan"], {"plan_id": "p1"})

    def test_non_ascii_is_not_escaped(self) -> None:
        frame = sse_frame(SSE.TOKEN, content="你好")
        self.assertIn("你好", frame)
        self.assertNotIn("\\u4f60", frame)

    def test_aborted_done_frame(self) -> None:
        frame = sse_frame(SSE.DONE, reason=REASON_ABORTED)
        body = json.loads(frame[len("data: ") :].strip())
        self.assertEqual(body["type"], "done")
        self.assertEqual(body["reason"], "aborted")


if __name__ == "__main__":
    unittest.main()
