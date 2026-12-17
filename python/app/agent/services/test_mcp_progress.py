"""mcp_progress：轮询宿主进度、帧字段、限流（轮询间隔）、调用结束即停止；以及经 call_mcp 的端到端转发。"""

from __future__ import annotations

import asyncio
import unittest
from typing import Any
from unittest.mock import patch

from app.agent.eventbus.names import (
    CUSTOM_EVENT_MCP_TOOL_FINISHED,
    CUSTOM_EVENT_MCP_TOOL_PROGRESS,
    CUSTOM_EVENT_MCP_TOOL_STARTED,
)
from app.agent.services import mcp_adapter
from app.agent.services.mcp_progress import forward_progress, progress_frame
from app.mcp.constants import (
    MCP_PROGRESS_MESSAGE_MAX_CHARS,
    ROUTE_MCP_CALL,
    ROUTE_MCP_PROGRESS,
)
from app.mcp.gateway import McpGateway
from app.mcp.progress import McpProgress, parse_progress

_FAST_POLL = 0.01
_EVENT = {"tool_call_id": "c1", "name": "mcp__fs__slow", "server": "fs", "tool": "slow"}
_OK = {"status": "ok", "content": [{"type": "text", "text": "done"}], "is_error": False, "truncated": False}


class _ProgressHost:
    """假宿主：progress 路由按 after_seq 回放预设的更新序列，并记录每次轮询。"""

    def __init__(self, updates: list[dict[str, Any]]) -> None:
        self.updates = updates
        self.polls: list[dict[str, Any]] = []

    async def __call__(self, route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG002
        if route != ROUTE_MCP_PROGRESS:
            raise AssertionError(route)
        self.polls.append(payload)
        newer = [u for u in self.updates if u["seq"] > payload["after_seq"]]
        return {"update": newer[-1], "running": True} if newer else {"running": True}


class _Recorder:
    def __init__(self) -> None:
        self.frames: list[tuple[str, dict[str, Any]]] = []

    async def __call__(self, name: str, payload: dict[str, Any], config: Any) -> None:  # noqa: ARG002
        self.frames.append((name, payload))


class ParseTests(unittest.TestCase):
    def test_frame_carries_ids_and_optional_fields(self) -> None:
        frame = progress_frame(_EVENT, McpProgress(seq=1, progress=3.0, total=10.0, message="step"))
        self.assertEqual(frame, {**_EVENT, "progress": 3.0, "total": 10.0, "message": "step"})
        bare = progress_frame(_EVENT, McpProgress(seq=2, progress=4.0))
        self.assertEqual(bare, {**_EVENT, "progress": 4.0})

    def test_parse_rejects_stale_and_invalid_updates(self) -> None:
        self.assertIsNone(parse_progress({"running": True}, 0))
        self.assertIsNone(parse_progress({"update": {"seq": 1, "progress": 1}}, 1))
        self.assertIsNone(parse_progress({"update": {"seq": 2, "progress": "x"}}, 0))
        self.assertIsNone(parse_progress({"update": {"seq": True, "progress": 1}}, 0))
        self.assertIsNone(parse_progress("nope", 0))
        long = "a\u200b\n" + "b" * (MCP_PROGRESS_MESSAGE_MAX_CHARS * 2)
        parsed = parse_progress({"update": {"seq": 3, "progress": 2, "total": "?", "message": long}}, 0)
        assert parsed is not None
        self.assertEqual((parsed.seq, parsed.progress, parsed.total), (3, 2.0, None))
        self.assertEqual(len(parsed.message), MCP_PROGRESS_MESSAGE_MAX_CHARS)
        self.assertNotIn("\n", parsed.message)


class ForwardTests(unittest.IsolatedAsyncioTestCase):
    async def test_emits_each_new_update_once_and_stops_with_the_call(self) -> None:
        host = _ProgressHost([{"seq": 1, "progress": 1}, {"seq": 2, "progress": 2, "total": 5, "message": "m"}])
        recorder = _Recorder()
        async with forward_progress(McpGateway(post=host), "c1", _EVENT, recorder, None, _FAST_POLL):
            for _ in range(200):
                if len(host.polls) >= 4:
                    break
                await asyncio.sleep(_FAST_POLL)
        self.assertEqual(len(recorder.frames), 1, recorder.frames)
        name, frame = recorder.frames[0]
        self.assertEqual(name, CUSTOM_EVENT_MCP_TOOL_PROGRESS)
        self.assertEqual(frame, {**_EVENT, "progress": 2.0, "total": 5.0, "message": "m"})
        self.assertEqual(host.polls[0], {"call_id": "c1", "after_seq": 0})
        self.assertTrue(all(poll["after_seq"] == 2 for poll in host.polls[1:]))
        polls_at_exit = len(host.polls)
        await asyncio.sleep(_FAST_POLL * 5)
        self.assertEqual(len(host.polls), polls_at_exit)

    async def test_poll_interval_throttles_frames(self) -> None:
        seq = 0

        async def _always_new(route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG001
            nonlocal seq
            seq += 1
            return {"update": {"seq": seq, "progress": seq}, "running": True}

        recorder = _Recorder()
        interval = 0.05
        loop = asyncio.get_running_loop()
        stamps: list[float] = []

        async def _stamp(name: str, payload: dict[str, Any], config: Any) -> None:
            stamps.append(loop.time())
            await recorder(name, payload, config)

        async with forward_progress(McpGateway(post=_always_new), "c1", _EVENT, _stamp, None, interval):
            await asyncio.sleep(interval * 4.5)
        self.assertGreaterEqual(len(stamps), 2)
        gaps = [later - earlier for earlier, later in zip(stamps, stamps[1:], strict=False)]
        self.assertTrue(all(gap >= interval * 0.9 for gap in gaps), gaps)

    async def test_noop_without_call_id_or_host(self) -> None:
        recorder = _Recorder()
        async with forward_progress(McpGateway(post=_ProgressHost([])), "", _EVENT, recorder, None, _FAST_POLL):
            await asyncio.sleep(_FAST_POLL * 3)
        async with forward_progress(McpGateway("http://127.0.0.1:0"), "c1", _EVENT, recorder, None, _FAST_POLL):
            await asyncio.sleep(_FAST_POLL * 3)
        self.assertEqual(recorder.frames, [])

    async def test_poll_errors_are_swallowed(self) -> None:
        async def _broken(route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG001
            raise RuntimeError("boom")

        recorder = _Recorder()
        async with forward_progress(McpGateway(post=_broken), "c1", _EVENT, recorder, None, _FAST_POLL):
            await asyncio.sleep(_FAST_POLL * 5)
        self.assertEqual(recorder.frames, [])


class CallMcpProgressTests(unittest.IsolatedAsyncioTestCase):
    async def test_call_mcp_forwards_progress_between_started_and_finished(self) -> None:
        events: list[tuple[str, dict[str, Any]]] = []
        progressed = asyncio.Event()

        async def _capture(name: str, payload: dict[str, Any], config: Any) -> None:  # noqa: ARG001
            events.append((name, payload))
            if name == CUSTOM_EVENT_MCP_TOOL_PROGRESS:
                progressed.set()

        async def _host(route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG001
            if route == ROUTE_MCP_PROGRESS:
                return {"update": {"seq": 1, "progress": 1, "total": 2}, "running": True}
            if route == ROUTE_MCP_CALL:
                await asyncio.wait_for(progressed.wait(), timeout=5)
                return dict(_OK)
            raise AssertionError(route)

        patcher = patch.object(mcp_adapter, "emit_custom_event", _capture)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(mcp_adapter.set_gateway_for_tests, None)
        mcp_adapter.set_gateway_for_tests(McpGateway(post=_host))
        # 用默认轮询间隔（真实路径）：第一次轮询在一个间隔后发生，宿主 call 等到进度帧发出才返回。
        text = await mcp_adapter.call_mcp("mcp__fs__slow", {}, {"thread_id": "t1", "tool_call_id": "c1"}, None)
        self.assertIn("done", text)
        names = [name for name, _ in events]
        self.assertEqual(names[0], CUSTOM_EVENT_MCP_TOOL_STARTED)
        self.assertEqual(names[-1], CUSTOM_EVENT_MCP_TOOL_FINISHED)
        progress = [payload for name, payload in events if name == CUSTOM_EVENT_MCP_TOOL_PROGRESS]
        self.assertEqual(progress, [{**_EVENT, "progress": 1.0, "total": 2.0}])


if __name__ == "__main__":
    unittest.main()
