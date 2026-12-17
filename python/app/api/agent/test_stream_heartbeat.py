"""`stream_heartbeat.with_heartbeat` 单测（长任务贯通 P0-B）。

覆盖：
  * 快速上游 → 原样透传，不注入 ping 帧；
  * 静默上游 → 注入 `SSE.PING` 帧，且不取消上游迭代；
  * 上游异常 → 排空后重抛。
"""

from __future__ import annotations

import asyncio
import json
import unittest
from collections.abc import AsyncIterator

from app.api.agent.sse import SSE
from app.api.agent.stream_heartbeat import with_heartbeat


def _types(frames: list[str]) -> list[str]:
    out = []
    for f in frames:
        assert f.startswith("data: ") and f.endswith("\n\n")
        out.append(json.loads(f[len("data: ") :].strip())["type"])
    return out


async def _fast_source(frames: list[str]) -> AsyncIterator[str]:
    for f in frames:
        yield f


async def _slow_source(frames: list[str], delay: float) -> AsyncIterator[str]:
    for f in frames:
        await asyncio.sleep(delay)
        yield f


def _frame(event_type: str) -> str:
    return f"data: {json.dumps({'type': event_type})}\n\n"


class WithHeartbeatTests(unittest.IsolatedAsyncioTestCase):
    async def test_passthrough_without_ping_when_fast(self) -> None:
        frames = [_frame(SSE.TOKEN), _frame(SSE.DONE)]
        out = [f async for f in with_heartbeat(_fast_source(frames), interval_seconds=10.0)]
        self.assertEqual(_types(out), [SSE.TOKEN, SSE.DONE])

    async def test_ping_injected_during_idle(self) -> None:
        frames = [_frame(SSE.DONE)]
        out = [f async for f in with_heartbeat(_slow_source(frames, delay=0.15), interval_seconds=0.04)]
        types = _types(out)
        self.assertIn(SSE.PING, types)
        self.assertEqual(types[-1], SSE.DONE)

    async def test_upstream_exception_is_reraised(self) -> None:
        async def _boom() -> AsyncIterator[str]:
            yield _frame(SSE.TOKEN)
            raise RuntimeError("boom")

        seen: list[str] = []
        with self.assertRaisesRegex(RuntimeError, "boom"):
            async for f in with_heartbeat(_boom(), interval_seconds=10.0):
                seen.append(f)
        self.assertEqual(_types(seen), [SSE.TOKEN])


if __name__ == "__main__":
    unittest.main()
