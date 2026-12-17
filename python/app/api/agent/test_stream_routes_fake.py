"""**P10-5b**：`stream_routes_fake.fake_react_event_stream` SSE wire 与 abort 行为锁。

fake 通道是 P10-5b sidecar smoke 的依赖项，必须保证：

  1. 默认（cancel 未触发）按 status → token×N → done 顺序发齐，并在 token
     文本里嵌入 spec 期望的 `FAKE_TOKEN_PREFIX` 前缀。
  2. cancel_event 在中段 set 时，下一个 yield 边界立刻 emit
     `_FAKE_ABORTED_DONE_FRAME`（带 `e2e_fake_sidecar=True` 字段），
     **不再**继续吐 token / done——这是 spec "stop → done.reason=aborted +
     e2e_fake_sidecar=true" 双向锁的支撑契约。
  3. cancel 在第一帧之前已 set 时，仅 emit `_FAKE_ABORTED_DONE_FRAME`。
  4. **P10-5b 评审收口（finding 2）**：fake 路径 abort 帧必须带
     `e2e_fake_sidecar=True` 字段，区别于生产路径
     [`cancel_state._ABORTED_DONE_FRAME`]（无该字段）与 Tauri host
     `emit_abort_done` 自合成兜底帧（无该字段）。该标记是 E2E spec 锁住
     "abort 帧真的来自 sidecar fake"的唯一手段。

把 fake 单测从 `test_stream_routes.py` 拆出来同时为了让真路径测试集
（ReactEventStreamTests / PlanEventStreamTests / AgentEventStreamTests /
WithCancelCleanupTests）保持单一职责，并避免 `test_stream_routes.py` 行
数突破 P7 §4.3.2 的 500 行硬护栏。
"""

from __future__ import annotations

import asyncio
import json
import unittest
from collections.abc import AsyncIterator
from unittest.mock import AsyncMock, patch

from app.api.agent import stream_routes_fake
from app.api.agent.sse import REASON_ABORTED, SSE


def _parse_frames(frames: list[str]) -> list[dict]:
    parsed = []
    for frame in frames:
        assert frame.startswith("data: ")
        assert frame.endswith("\n\n")
        parsed.append(json.loads(frame[len("data: ") :].strip()))
    return parsed


async def _drain(gen: AsyncIterator[str]) -> list[str]:
    return [chunk async for chunk in gen]


def _quiet_logger(name: str) -> object:
    import logging

    log = logging.getLogger(name)
    log.addHandler(logging.NullHandler())
    log.propagate = False
    return log


class FakeReactEventStreamTests(unittest.IsolatedAsyncioTestCase):
    async def test_fake_stream_normal_completion(self) -> None:
        cancel_event = asyncio.Event()

        with patch.object(stream_routes_fake.asyncio, "sleep", new=AsyncMock(return_value=None)):
            frames = await _drain(
                stream_routes_fake.fake_react_event_stream(
                    cancel_event=cancel_event,
                    log=_quiet_logger("test.fake.normal"),
                    thread_id="t-fake-normal",
                )
            )

        payloads = _parse_frames(frames)
        types = [p["type"] for p in payloads]
        expected_token_count = stream_routes_fake.FAKE_TOKEN_COUNT
        self.assertEqual(
            types,
            [SSE.STATUS, *([SSE.TOKEN] * expected_token_count), SSE.DONE],
        )
        for i, payload in enumerate(payloads[1 : 1 + expected_token_count], start=1):
            self.assertEqual(
                payload["content"],
                f"{stream_routes_fake.FAKE_TOKEN_PREFIX}-{i}",
            )

    async def test_fake_stream_aborts_at_yield_boundary(self) -> None:
        """cancel_event 在第 2 个 token 之后 set；spec 期望立刻收到 aborted done，
        且不再有任何 token / 正常 done 帧。"""
        cancel_event = asyncio.Event()
        emitted_token_count = 0

        async def _maybe_cancel(_delay: float) -> None:
            # 每次 fake 路径的 sleep 都进这里——前两次放过，让 status + 2 个 token
            # 已 emit；第三次回调时 set cancel_event，下一帧 yield 边界即应 abort。
            nonlocal emitted_token_count
            if emitted_token_count >= 2:
                cancel_event.set()
            emitted_token_count += 1

        with patch.object(stream_routes_fake.asyncio, "sleep", new=AsyncMock(side_effect=_maybe_cancel)):
            frames = await _drain(
                stream_routes_fake.fake_react_event_stream(
                    cancel_event=cancel_event,
                    log=_quiet_logger("test.fake.abort"),
                    thread_id="t-fake-abort",
                )
            )

        payloads = _parse_frames(frames)
        types = [p["type"] for p in payloads]
        # 期望序列：status → token-1 → token-2 → aborted done
        self.assertEqual(
            types,
            [SSE.STATUS, SSE.TOKEN, SSE.TOKEN, SSE.DONE],
        )
        self.assertEqual(payloads[-1].get("reason"), REASON_ABORTED)
        # **P10-5b 评审收口（finding 2）**：abort 帧必须带 `e2e_fake_sidecar=True`
        # 字段以便 E2E spec 区分"sidecar 真发的 abort"与"host 自合成兜底"。
        self.assertIs(payloads[-1].get("e2e_fake_sidecar"), True)
        # 反向锁：tail token (`...-{FAKE_TOKEN_COUNT}`) 不得出现——出现说明
        # cancel 没在中段触发，整条 abort 链路就是假绿。
        last_marker = f"{stream_routes_fake.FAKE_TOKEN_PREFIX}-{stream_routes_fake.FAKE_TOKEN_COUNT}"
        for payload in payloads:
            self.assertNotEqual(payload.get("content"), last_marker)

    async def test_fake_stream_cancel_before_start_emits_only_aborted(self) -> None:
        cancel_event = asyncio.Event()
        cancel_event.set()

        with patch.object(stream_routes_fake.asyncio, "sleep", new=AsyncMock(return_value=None)):
            frames = await _drain(
                stream_routes_fake.fake_react_event_stream(
                    cancel_event=cancel_event,
                    log=_quiet_logger("test.fake.precancel"),
                    thread_id="t-fake-precancel",
                )
            )

        self.assertEqual(len(frames), 1)
        payload = json.loads(frames[0][len("data: ") :].strip())
        self.assertEqual(payload["type"], SSE.DONE)
        self.assertEqual(payload["reason"], REASON_ABORTED)
        # **P10-5b 评审收口（finding 2）**：pre-cancel 路径 abort 帧也必须带
        # `e2e_fake_sidecar=True`，与 mid-flight 路径同口径，避免分支不对齐
        # 让 spec 在某条路径下意外假绿。
        self.assertIs(payload.get("e2e_fake_sidecar"), True)

    async def test_fake_aborted_frame_constant_carries_distinguishing_field(self) -> None:
        """**P10-5b 评审收口（finding 2）**：常量 `_FAKE_ABORTED_DONE_FRAME` 锁字面量。

        如果有人把 `_FAKE_ABORTED_DONE_FRAME` 与生产路径的
        [`cancel_state._ABORTED_DONE_FRAME`] 合并 / 漏掉 `e2e_fake_sidecar`
        字段，spec 的强判据 `e2e_fake_sidecar === true` 立刻假绿——这条
        断言把这种回归在单测层面就拦下来。
        """
        from app.api.agent import cancel_state

        fake_frame = stream_routes_fake._FAKE_ABORTED_DONE_FRAME
        prod_frame = cancel_state._ABORTED_DONE_FRAME

        # 字面量层面就要不同——若相等说明 fake 帧没带额外字段。
        self.assertNotEqual(
            fake_frame,
            prod_frame,
            "fake aborted done 帧必须与生产路径帧字面不同（前者带 e2e_fake_sidecar=True）",
        )

        fake_payload = json.loads(fake_frame[len("data: ") :].strip())
        self.assertEqual(fake_payload["type"], SSE.DONE)
        self.assertEqual(fake_payload["reason"], REASON_ABORTED)
        self.assertIs(fake_payload.get("e2e_fake_sidecar"), True)

        prod_payload = json.loads(prod_frame[len("data: ") :].strip())
        # 生产帧不得带这个字段——一旦带上等于 E2E 标记泄漏到生产路径。
        self.assertNotIn("e2e_fake_sidecar", prod_payload)


if __name__ == "__main__":
    unittest.main()
