"""P7-6 迁移自 `app/test_agent_stream_cancel.py`：

- 全部 cancel state / SSE 常量 case（守卫见 `app/api/test_transport.py`） 直接打 canonical
  模块 `app.api.agent.cancel_state`；
- 容量上限的 monkeypatch 对象是 `cancel_state` 本身：只有改它才能影响
  `_record_pending_cancel` 内部读到的全局值。
"""

import unittest

from app.api.agent import cancel_state


class AgentStreamCancelTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        cancel_state._stream_cancel_events.clear()
        cancel_state._stream_cancel_threads.clear()
        cancel_state._pending_cancel_streams.clear()
        cancel_state._completed_streams.clear()

    async def asyncTearDown(self) -> None:
        cancel_state._stream_cancel_events.clear()
        cancel_state._stream_cancel_threads.clear()
        cancel_state._pending_cancel_streams.clear()
        cancel_state._completed_streams.clear()

    async def test_cancel_sets_registered_stream_event(self) -> None:
        event = await cancel_state._register_stream_cancel("thread-1")

        outcome = await cancel_state._cancel_stream("thread-1")

        self.assertEqual(outcome, "cancelled")
        self.assertTrue(event.is_set())

    async def test_registering_same_thread_cancels_previous_event(self) -> None:
        first = await cancel_state._register_stream_cancel("thread-1")
        second = await cancel_state._register_stream_cancel("thread-1")

        self.assertTrue(first.is_set())
        self.assertFalse(second.is_set())

    async def test_unregister_only_removes_matching_event(self) -> None:
        first = await cancel_state._register_stream_cancel("thread-1")
        second = await cancel_state._register_stream_cancel("thread-1")

        await cancel_state._unregister_stream_cancel("thread-1", first)
        self.assertIs(cancel_state._stream_cancel_events["thread-1"], second)

        await cancel_state._unregister_stream_cancel("thread-1", second)
        self.assertNotIn("thread-1", cancel_state._stream_cancel_events)

    async def test_cancel_before_register_marks_next_stream_cancelled(self) -> None:
        outcome = await cancel_state._cancel_stream("thread-1", "stream-1")
        event = await cancel_state._register_stream_cancel("thread-1", "stream-1")

        self.assertEqual(outcome, "armed")
        self.assertTrue(event.is_set())
        self.assertNotIn("stream-1", cancel_state._pending_cancel_streams)

    async def test_late_cancel_for_completed_stream_is_dropped(self) -> None:
        """旧流尾巴的迟到 cancel 不再污染 pending；新流也不受波及。

        第二轮深度评审修复（_pending_cancel_streams 内存泄漏）：之前 stream_id
        已 unregister 后再收 cancel 会进入 pending 集合并永驻，导致长期运行后
        集合无界增长。修复后这类 cancel 命中 completed LRU → 返回 `completed_noop`。
        """
        old = await cancel_state._register_stream_cancel("thread-1", "stream-old")
        await cancel_state._unregister_stream_cancel("thread-1", old, "stream-old")

        outcome = await cancel_state._cancel_stream("thread-1", "stream-old")
        new = await cancel_state._register_stream_cancel("thread-1", "stream-new")

        self.assertEqual(outcome, "completed_noop")
        self.assertFalse(new.is_set())
        self.assertNotIn("stream-old", cancel_state._pending_cancel_streams)
        self.assertIn("stream-old", cancel_state._completed_streams)

    async def test_unregister_does_not_record_thread_id_only_key(self) -> None:
        """thread_id 兜底键不入 completed LRU，否则会让"先取消后注册"被误吞。"""
        event = await cancel_state._register_stream_cancel("thread-1")
        await cancel_state._unregister_stream_cancel("thread-1", event)

        self.assertNotIn("thread-1", cancel_state._completed_streams)

    async def test_pending_cancel_set_is_size_capped(self) -> None:
        """pending cancel 数量超过 [`_PENDING_CANCEL_MAX`] 时按 FIFO 淘汰最早条目。"""
        original_max = cancel_state._PENDING_CANCEL_MAX
        cancel_state._PENDING_CANCEL_MAX = 3
        try:
            for i in range(5):
                await cancel_state._cancel_stream(f"thread-{i}", f"stream-{i}")
            self.assertEqual(len(cancel_state._pending_cancel_streams), 3)
            self.assertNotIn("stream-0", cancel_state._pending_cancel_streams)
            self.assertNotIn("stream-1", cancel_state._pending_cancel_streams)
            self.assertIn("stream-2", cancel_state._pending_cancel_streams)
            self.assertIn("stream-3", cancel_state._pending_cancel_streams)
            self.assertIn("stream-4", cancel_state._pending_cancel_streams)
        finally:
            cancel_state._PENDING_CANCEL_MAX = original_max

    async def test_completed_streams_set_is_size_capped(self) -> None:
        """completed LRU 满后按 FIFO 淘汰最早条目，避免无界增长。"""
        original_max = cancel_state._COMPLETED_STREAMS_MAX
        cancel_state._COMPLETED_STREAMS_MAX = 3
        try:
            for i in range(5):
                event = await cancel_state._register_stream_cancel(f"thread-{i}", f"stream-{i}")
                await cancel_state._unregister_stream_cancel(f"thread-{i}", event, f"stream-{i}")
            self.assertEqual(len(cancel_state._completed_streams), 3)
            self.assertNotIn("stream-0", cancel_state._completed_streams)
            self.assertNotIn("stream-1", cancel_state._completed_streams)
            self.assertIn("stream-2", cancel_state._completed_streams)
            self.assertIn("stream-3", cancel_state._completed_streams)
            self.assertIn("stream-4", cancel_state._completed_streams)
        finally:
            cancel_state._COMPLETED_STREAMS_MAX = original_max

    async def test_completed_lru_capacity_lock_value(self) -> None:
        """容量上限锁值回归（防止意外放大/缩小被遗忘）。"""
        self.assertEqual(cancel_state._COMPLETED_STREAMS_MAX, 1024)
        self.assertEqual(cancel_state._PENDING_CANCEL_MAX, 256)


class SseConstantsLockValues(unittest.TestCase):
    def test_sse_type_constants(self) -> None:
        self.assertEqual(cancel_state.SSE_TYPE_DONE, "done")
        self.assertEqual(cancel_state.SSE_TYPE_ERROR, "error")
        self.assertEqual(cancel_state.SSE_REASON_ABORTED, "aborted")

    def test_aborted_done_frame_contains_expected_json(self) -> None:
        import json

        data = cancel_state._ABORTED_DONE_FRAME
        self.assertTrue(data.startswith("data: "))
        self.assertTrue(data.endswith("\n\n"))
        payload = json.loads(data[len("data: ") :].strip())
        self.assertEqual(payload["type"], "done")
        self.assertEqual(payload["reason"], "aborted")


class CancelEndpointWireShapeTests(unittest.IsolatedAsyncioTestCase):
    """`/cancel` 响应的向后兼容契约：

    - `cancelled` 字段永远存在且为 `True`（旧前端只看这个）；
    - `state` 字段必须等于 `_cancel_stream` 的 outcome——三态各一条。
    """

    async def asyncSetUp(self) -> None:
        cancel_state._stream_cancel_events.clear()
        cancel_state._stream_cancel_threads.clear()
        cancel_state._pending_cancel_streams.clear()
        cancel_state._completed_streams.clear()

    async def asyncTearDown(self) -> None:
        cancel_state._stream_cancel_events.clear()
        cancel_state._stream_cancel_threads.clear()
        cancel_state._pending_cancel_streams.clear()
        cancel_state._completed_streams.clear()

    def _client(self):
        """构造 TestClient，请求都装成宿主经管道自己发的（守卫本身见 `app/api/test_transport.py`）。"""
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        from app.api.agent import thread_routes
        from app.api.transport import as_pipe_request

        app = FastAPI()
        app.include_router(thread_routes.router)
        return TestClient(as_pipe_request(app, internal=True))

    async def test_response_shape_for_cancelled_outcome(self) -> None:
        await cancel_state._register_stream_cancel("thread-w", "stream-w")
        client = self._client()

        resp = client.post(
            "/cancel",
            json={"thread_id": "thread-w", "stream_id": "stream-w"},
        )

        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertTrue(body["success"])
        self.assertTrue(body["data"]["cancelled"])
        self.assertEqual(body["data"]["state"], "cancelled")

    async def test_response_shape_for_completed_noop_outcome(self) -> None:
        event = await cancel_state._register_stream_cancel("thread-w", "stream-old")
        await cancel_state._unregister_stream_cancel("thread-w", event, "stream-old")
        client = self._client()

        resp = client.post(
            "/cancel",
            json={"thread_id": "thread-w", "stream_id": "stream-old"},
        )

        body = resp.json()
        self.assertTrue(body["data"]["cancelled"])
        self.assertEqual(body["data"]["state"], "completed_noop")

    async def test_response_shape_for_armed_outcome(self) -> None:
        client = self._client()

        resp = client.post(
            "/cancel",
            json={"thread_id": "thread-w", "stream_id": "stream-future"},
        )

        body = resp.json()
        self.assertTrue(body["data"]["cancelled"])
        self.assertEqual(body["data"]["state"], "armed")


if __name__ == "__main__":
    unittest.main()
