"""超长先压缩再用原模型重试一次（overflow_compact / agent_node_overflow）的定向测试。"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from app.agent.context import autocompact
from app.agent.context.autocompact import known_context_window
from app.agent.context.compact import SUMMARY_HANDOFF_PREFIX, CompactResult
from app.agent.context.config import DEFAULT_CONTEXT_WINDOW
from app.agent.context.overflow_compact import (
    OverflowCompactFailed,
    OverflowCompactRequested,
    OverflowPlan,
    compact_on_overflow,
    compact_window,
    latest_input,
    overflow_checked,
    overflow_forces,
    overflow_ledger,
    overflow_requested,
    plan_for_overflow,
    with_overflow_plan,
    without_compaction,
)
from app.agent.model_failover import classify_failover_reason, invoke_with_failover
from app.agent.nodes import agent_node_support as support_module
from app.agent.nodes.agent_node_overflow import with_overflow_compact
from app.llm.proxy.errors import BackendProxyHttpError, UpstreamErrorInfo
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage
from app.runtime.context import current_turn_id


def _overflow(upstream: dict | None = None, code: str = "CONTEXT_TIER_LIMIT_EXCEEDED") -> BackendProxyHttpError:
    return BackendProxyHttpError(
        UpstreamErrorInfo(status=400, category="x", detail="d", code=code, upstream_error=upstream)
    )


async def _window_of(key: str) -> int:
    return {"m": 1_000_000}.get(key, 0)


class OverflowCompactTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        overflow_ledger.clear()
        autocompact._KNOWN_WINDOWS.clear()
        self._turn = current_turn_id.set("turn-1")

    def tearDown(self) -> None:
        current_turn_id.reset(self._turn)
        autocompact._KNOWN_WINDOWS.clear()

    def test_default_window_is_128k_and_bad_profile_values_fall_back(self) -> None:
        self.assertEqual(DEFAULT_CONTEXT_WINDOW, 128_000)
        for value in (None, 0, -1, True, "200000"):
            self.assertEqual(known_context_window("m", value), 128_000)
        self.assertEqual(known_context_window("m", 1_000_000), 1_000_000)

    async def test_target_prefers_upstream_window_and_remembers_it(self) -> None:
        exc = _overflow({"upstream_context_window_tokens": 131_072, "context_window_tokens": 1_000_000})
        plan = await plan_for_overflow(exc, "m", _window_of)
        self.assertEqual(plan, OverflowPlan("m", 131_072))
        # 之后的自动压缩按真实窗口算（档案 1M 偏大）。
        self.assertEqual(known_context_window("m", 1_000_000), 131_072)

    async def test_target_falls_back_to_registered_then_profile_window(self) -> None:
        plan = await plan_for_overflow(_overflow({"context_window_tokens": 200_000}), "m", _window_of)
        self.assertEqual(plan.context_window, 200_000)
        plan = await plan_for_overflow(_overflow(), "m", _window_of)
        self.assertEqual(plan.context_window, 1_000_000)
        plan = await plan_for_overflow(_overflow(), "unknown", _window_of)
        self.assertEqual(plan.context_window, DEFAULT_CONTEXT_WINDOW)

    async def test_only_overflow_codes_count(self) -> None:
        wrapped = RuntimeError("retries exhausted")  # 重试守卫包过一层也认（沿异常链找信封）
        wrapped.__cause__ = _overflow(code="CONTEXT_LENGTH_EXCEEDED")
        self.assertIsNotNone(await plan_for_overflow(wrapped, "m", _window_of))
        self.assertIsNone(await plan_for_overflow(_overflow(code="RATE_LIMITED"), "m", _window_of))
        # 只看码：纯文本的超长说法不触发压缩（照旧交给兜底切换）。
        text_only = RuntimeError("Backend LLM error: maximum context length exceeded")
        self.assertIsNone(await plan_for_overflow(text_only, "m", _window_of))

    async def test_guard_requests_compaction_once_per_model_per_turn(self) -> None:
        attempt = AsyncMock(side_effect=_overflow({"upstream_context_window_tokens": 65_536}))
        guarded = compact_on_overflow(attempt, _window_of, "m")
        with self.assertRaises(OverflowCompactRequested) as caught:
            await guarded("m")
        request = caught.exception
        self.assertEqual(request.plan, OverflowPlan("m", 65_536))
        # 不挂原异常：切换分类看不到超长码，不会先换模型。
        self.assertIsNone(request.__context__)
        self.assertIsNone(request.__cause__)
        self.assertIsNone(classify_failover_reason(request))
        with self.assertRaises(BackendProxyHttpError):
            await guarded("m")
        # 换了一轮可以再压一次。
        current_turn_id.set("turn-2")
        with self.assertRaises(OverflowCompactRequested):
            await guarded("m")

    async def test_guard_ignores_fallback_models(self) -> None:
        guarded = compact_on_overflow(AsyncMock(side_effect=_overflow()), _window_of, "m")
        with self.assertRaises(BackendProxyHttpError):
            await guarded("backup")

    async def test_failover_loop_does_not_switch_before_compacting(self) -> None:
        calls: list[str] = []

        async def attempt(key: str) -> str:
            calls.append(key)
            raise _overflow()

        with patch("app.agent.model_failover.emit_custom_event", new=AsyncMock()) as emit:
            with self.assertRaises(OverflowCompactRequested):
                await invoke_with_failover(
                    compact_on_overflow(attempt, _window_of, "m"),
                    model_id="m",
                    source="agent",
                    window_of=_window_of,
                    enabled_loader=AsyncMock(return_value={"m", "big"}),
                    chain_loader=lambda: ["big"],
                )
        self.assertEqual(calls, ["m"])
        emit.assert_not_awaited()

    async def test_node_wrapper_reruns_once_with_plan(self) -> None:
        seen: list[dict] = []

        async def node(state, config=None):
            seen.append(state)
            if len(seen) == 1:
                raise OverflowCompactRequested(OverflowPlan("m", 65_536))
            return {"ok": True}

        wrapped = with_overflow_compact(node)
        with patch("app.agent.nodes.agent_node_overflow.cancel_background_compact") as cancel:
            self.assertEqual(await wrapped({"messages": []}, None), {"ok": True})
        cancel.assert_called_once()
        self.assertFalse(overflow_requested(seen[0]))
        self.assertTrue(overflow_requested(seen[1]))
        self.assertEqual(compact_window(seen[1], "m", 1_000_000), 65_536)
        self.assertEqual(compact_window(seen[0], "m", 1_000_000), 1_000_000)

    async def test_node_wrapper_lets_second_request_and_other_errors_through(self) -> None:
        node = AsyncMock(side_effect=OverflowCompactRequested(OverflowPlan("m", 1)))
        with patch("app.agent.nodes.agent_node_overflow.cancel_background_compact"):
            with self.assertRaises(OverflowCompactRequested):
                await with_overflow_compact(node)({}, None)
        self.assertEqual(node.await_count, 2)
        self.assertEqual(with_overflow_plan({"a": 1}, OverflowPlan("m", 1))["a"], 1)

    def test_latest_input_is_last_user_message_plus_trailing_tool_results(self) -> None:
        old = HumanMessage(content="old")
        user = HumanMessage(content="now")
        call = AIMessage(content="", tool_calls=[{"name": "grep", "args": {}, "id": "c1"}])
        result = ToolMessage(content="r", tool_call_id="c1")
        stale = ToolMessage(content="s", tool_call_id="c0")
        self.assertEqual(latest_input([old, stale, user, call, result]), [user, result])
        self.assertEqual(latest_input([old, AIMessage(content="a"), user]), [user])

    async def test_latest_input_larger_than_target_goes_straight_to_failover(self) -> None:
        huge = [HumanMessage(content="x" * 400_000)]
        exc = _overflow({"upstream_context_window_tokens": 32_768})
        self.assertIsNone(await plan_for_overflow(exc, "m", _window_of, huge))
        guarded = compact_on_overflow(AsyncMock(side_effect=exc), _window_of, "m", huge)
        with self.assertRaises(BackendProxyHttpError):
            await guarded("m")
        # 没记账：同一轮里输入变小后仍可压一次。
        self.assertTrue(overflow_ledger.claim("m"))
        small = [HumanMessage(content="hi")]
        self.assertIsNotNone(await plan_for_overflow(exc, "m", _window_of, small))

    async def test_overflow_checked_turns_compaction_failure_into_signal(self) -> None:
        plan = OverflowPlan("m", 65_536)
        state = with_overflow_plan({}, plan)
        ok = CompactResult(summary_msg=HumanMessage(content=SUMMARY_HANDOFF_PREFIX + "s"), summary_text="s")
        failed = CompactResult(failed=True, failure_reason="summary call overflowed")
        self.assertIs(await overflow_checked(state, AsyncMock(return_value=ok))(), ok)
        for compact in (AsyncMock(side_effect=RuntimeError("net down")), AsyncMock(return_value=failed)):
            with self.assertRaises(OverflowCompactFailed) as caught:
                await overflow_checked(state, compact)()
            self.assertIsNone(caught.exception.__context__)
            self.assertIsNone(classify_failover_reason(caught.exception))
        # 不在超长重跑里，或计划是「不压缩」时原样返回。
        raw = AsyncMock(return_value=failed)
        self.assertIs(overflow_checked({}, raw), raw)
        self.assertIs(overflow_checked(with_overflow_plan({}, without_compaction(plan)), raw), raw)
        self.assertTrue(overflow_requested(with_overflow_plan({}, without_compaction(plan))))
        self.assertFalse(overflow_forces(with_overflow_plan({}, without_compaction(plan))))

    async def test_compaction_failure_switches_to_bigger_window_model(self) -> None:
        """压缩失败 → 发压缩失败帧 → 用原 state 进入兜底切换，换到窗口更大的模型。"""
        calls: list[str] = []
        compactions: list[dict] = []

        async def windows(key: str) -> int:
            return {"m": 128_000, "big": 1_000_000}.get(key, 0)

        async def attempt(key: str) -> str:
            calls.append(key)
            if key == "m":
                raise _overflow({"upstream_context_window_tokens": 131_072})
            return f"answer from {key}"

        async def broken_compact(*_args, **_kwargs):
            raise RuntimeError("summary request overflowed")

        async def node(state, config=None):
            if overflow_forces(state):
                compactions.append(state)
                await overflow_checked(state, broken_compact)()
            return await invoke_with_failover(
                compact_on_overflow(attempt, windows, "m", [HumanMessage(content="hi")]),
                model_id="m",
                source="agent",
                window_of=windows,
                enabled_loader=AsyncMock(return_value={"m", "big"}),
                chain_loader=lambda: ["big"],
            )

        with (
            patch("app.agent.model_failover.emit_custom_event", new=AsyncMock()) as failover_event,
            patch("app.agent.nodes.agent_node_overflow.cancel_background_compact"),
            patch("app.agent.nodes.agent_node_overflow._emit_compact_event", new=AsyncMock()) as compact_event,
        ):
            resp = await with_overflow_compact(node)({"messages": []}, None)
        self.assertEqual(resp[0], "answer from big")
        self.assertEqual(calls, ["m", "m", "big"])
        self.assertEqual(len(compactions), 1)
        compact_event.assert_awaited_once()
        failover_event.assert_awaited()


class _Engine:
    async def get_model_profile(self, _model_id):
        return {"context_window": 1_000_000}


class MaybeCompactOverflowTest(unittest.IsolatedAsyncioTestCase):
    """``_maybe_compact`` 在超长重跑里的两种计划：强制压（失败则抛信号）、不压。"""

    def _state(self, plan: OverflowPlan) -> dict:
        return with_overflow_plan({"model_config": {"agent": "m"}, "surface": "local"}, plan)

    async def test_forced_compaction_failure_raises_signal_and_skips_background(self) -> None:
        stage = AsyncMock()
        with (
            patch.object(support_module, "background_compact_stage", stage),
            patch.object(support_module, "_emit_compact_event", new=AsyncMock()),
            patch.object(support_module, "compact_conversation", AsyncMock(side_effect=RuntimeError("boom"))),
        ):
            with self.assertRaises(OverflowCompactFailed):
                await support_module._maybe_compact(
                    [HumanMessage(content="hi")], self._state(OverflowPlan("m", 65_536)), _Engine(), None
                )
        stage.assert_not_awaited()

    async def test_skip_plan_does_not_compact(self) -> None:
        compact = AsyncMock()
        messages = [HumanMessage(content="x" * 1_000_000)]
        with (
            patch.object(support_module, "background_compact_stage", AsyncMock()) as stage,
            patch.object(support_module, "_emit_compact_event", new=AsyncMock()),
            patch.object(support_module, "compact_conversation", compact),
        ):
            out, compacted, *_ = await support_module._maybe_compact(
                messages, self._state(without_compaction(OverflowPlan("m", 65_536))), _Engine(), None
            )
        self.assertIs(out, messages)
        self.assertFalse(compacted)
        compact.assert_not_awaited()
        stage.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
