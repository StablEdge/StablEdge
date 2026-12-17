"""model_failover / network_wait / network_restored 自定义事件 → SSE 帧（含子代理 worker_ 前缀）。"""

from __future__ import annotations

import asyncio
import unittest
from unittest.mock import patch

from app.api.agent import stream_routes
from app.api.agent import test_stream_routes as base
from app.api.agent.sse import SSE
from app.api.agent.stream_event_policy import WORKER_SCOPED_CUSTOM_EVENTS

_EVENTS = [
    (
        "model_failover",
        {"from_model": "a", "to_model": "b", "reason": "rate_limited", "source": "agent"},
    ),
    ("network_wait", {"source": "agent", "started_at": 1, "poll_interval": 5.0}),
    ("network_restored", {"source": "agent", "started_at": 1, "restored_at": 2, "waited_seconds": 1.0}),
]


class FailoverStreamFrameTests(unittest.IsolatedAsyncioTestCase):
    async def test_custom_events_translate_to_same_named_frames(self) -> None:
        graph_events = [{"event": "on_custom_event", "name": name, "data": data} for name, data in _EVENTS]
        with patch.object(stream_routes, "drain_agent_outputs", return_value=[]):
            frames = await base._drain(
                stream_routes._react_event_stream(
                    graph=base._DummyGraph(graph_events),
                    initial_state={},
                    config_dict={},
                    cancel_event=asyncio.Event(),
                    thread_id="t1",
                    mention_users=None,
                    user_message_preview="",
                    log=base._quiet_logger("test.react.failover"),
                )
            )
        payloads = base._parse_frames(frames)
        self.assertEqual(
            [p["type"] for p in payloads[:3]],
            [SSE.MODEL_FAILOVER, SSE.NETWORK_WAIT, SSE.NETWORK_RESTORED],
        )
        self.assertEqual(payloads[0]["to_model"], "b")
        self.assertEqual(payloads[0]["reason"], "rate_limited")
        self.assertEqual(payloads[1]["poll_interval"], 5.0)
        self.assertEqual(payloads[2]["waited_seconds"], 1.0)

    def test_worker_scoped_mapping_registered(self) -> None:
        self.assertEqual(WORKER_SCOPED_CUSTOM_EVENTS["model_failover"], SSE.WORKER_MODEL_FAILOVER)
        self.assertEqual(WORKER_SCOPED_CUSTOM_EVENTS["network_wait"], SSE.WORKER_NETWORK_WAIT)
        self.assertEqual(WORKER_SCOPED_CUSTOM_EVENTS["network_restored"], SSE.WORKER_NETWORK_RESTORED)


if __name__ == "__main__":
    unittest.main()
