"""兜底模型切换单测：错误分类表、选模型规则、切换循环与次数上限。"""

from __future__ import annotations

import random
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from app.agent import model_failover
from app.agent.model_failover import (
    FallbackChainStore,
    classify_failover_reason,
    failover_attempts,
    invoke_with_failover,
    reset_failover_fields,
    select_fallback_model,
)
from app.agent.model_failover_constants import (
    CUSTOM_EVENT_MODEL_FAILOVER,
    FAILOVER_REASON_CONTEXT_OVERFLOW,
    FAILOVER_REASON_MODEL_UNAVAILABLE,
    FAILOVER_REASON_QUOTA_EXHAUSTED,
    FAILOVER_REASON_RATE_LIMITED,
    FAILOVER_REASON_TRANSIENT_EXHAUSTED,
    MAX_FALLBACK_CHAIN_LENGTH,
    MAX_MODEL_FAILOVERS,
    NETWORK_OFFLINE_ATTR,
    STATE_FAILOVER_MODEL,
    STATE_FAILOVER_RECHECK_AT,
    STATE_FAILOVER_TRIED_MODELS,
)
from app.llm.proxy.errors import BackendProxyHttpError, UpstreamErrorInfo


def _http(status: int, code: str | None = None, *, retryable: bool | None = None, category: str = "x") -> Exception:
    return BackendProxyHttpError(
        UpstreamErrorInfo(status=status, category=category, detail="d", code=code, retryable=retryable)
    )


async def _windows(table: dict[str, int]):
    async def window_of(key: str) -> int:
        return table.get(key, 0)

    return window_of


class ClassifyFailoverReasonTests(unittest.TestCase):
    def test_switchable_categories(self) -> None:
        cases = [
            (_http(429, "PROVIDER_RATE_LIMITED", retryable=True), FAILOVER_REASON_RATE_LIMITED),
            (_http(403, "QUOTA_EXHAUSTED"), FAILOVER_REASON_RATE_LIMITED),
            (_http(429), FAILOVER_REASON_RATE_LIMITED),
            (_http(404, "MODEL_NOT_FOUND"), FAILOVER_REASON_MODEL_UNAVAILABLE),
            (_http(400, "MODEL_NOT_AVAILABLE"), FAILOVER_REASON_MODEL_UNAVAILABLE),
            (_http(404), FAILOVER_REASON_MODEL_UNAVAILABLE),
            (_http(400, "CONTEXT_TIER_LIMIT_EXCEEDED"), FAILOVER_REASON_CONTEXT_OVERFLOW),
            (_http(502, "PROVIDER_OVERLOADED", retryable=True), FAILOVER_REASON_TRANSIENT_EXHAUSTED),
            (httpx.ReadTimeout("read timed out"), FAILOVER_REASON_TRANSIENT_EXHAUSTED),
            (RuntimeError("Backend LLM error: maximum context length exceeded"), FAILOVER_REASON_CONTEXT_OVERFLOW),
            (RuntimeError("Backend LLM error: MODEL_NOT_FOUND"), FAILOVER_REASON_MODEL_UNAVAILABLE),
            (RuntimeError("Backend LLM error: PROVIDER_RATE_LIMITED"), FAILOVER_REASON_RATE_LIMITED),
            # 模型服务额度用尽：单独的原因，不归入限流（文本里的 quota_exhausted 是它的子串）。
            (_http(402, "PROVIDER_QUOTA_EXHAUSTED", retryable=False), FAILOVER_REASON_QUOTA_EXHAUSTED),
            (RuntimeError("Backend LLM error: PROVIDER_QUOTA_EXHAUSTED: x"), FAILOVER_REASON_QUOTA_EXHAUSTED),
        ]
        for exc, expected in cases:
            with self.subTest(exc=repr(exc)):
                self.assertEqual(classify_failover_reason(exc), expected)

    def test_never_switch_categories(self) -> None:
        cases = [
            _http(401, "DESKTOP_TOKEN_EXPIRED"),
            _http(401, "DESKTOP_TOKEN_INVALID"),
            _http(401),
            _http(403, "AGENT_ACCESS_DENIED"),
            _http(403),
            _http(502, "PROVIDER_AUTH_FAILED"),
            _http(409, "QUOTA_EXHAUSTED"),
            _http(409, category="dab_prompt_cache_conflict"),
            _http(500, "SKILL_PROTECTED_CONTENT_LEAK", category="protected_content_leak"),
            _http(422, "VALIDATION_ERROR"),
            _http(400),
            _http(400, "INVALID_TOOL_HISTORY"),
            _http(502, "PROVIDER_RESPONSE_INCOMPLETE", retryable=False),
            ValueError("bad argument"),
            RuntimeError("Backend LLM HTTP 409: conflict"),
            RuntimeError("LeakGuard blocked protected content"),
            _http(404, "MODEL_UNAVAILABLE_NO_FALLBACK", retryable=False),  # 已经是「无候选」的终局码
            _http(402, "COMPANY_BALANCE_INSUFFICIENT", retryable=False),  # P-037：换模型照样扣公司的钱
            RuntimeError("Backend LLM error: COMPANY_BALANCE_INSUFFICIENT: company wallet exhausted"),
        ]
        for exc in cases:
            with self.subTest(exc=repr(exc)):
                self.assertIsNone(classify_failover_reason(exc))

    def test_wrapped_chain_uses_structured_cause(self) -> None:
        try:
            try:
                raise _http(404, "MODEL_NOT_FOUND")
            except BackendProxyHttpError as inner:
                raise RuntimeError("wrapped") from inner
        except RuntimeError as outer:
            self.assertEqual(classify_failover_reason(outer), FAILOVER_REASON_MODEL_UNAVAILABLE)

    def test_network_offline_never_switches(self) -> None:
        exc = httpx.ConnectError("offline")
        setattr(exc, NETWORK_OFFLINE_ATTR, True)
        self.assertIsNone(classify_failover_reason(exc))


class SelectFallbackModelTests(unittest.IsolatedAsyncioTestCase):
    async def test_chain_order_skips_tried_and_disabled(self) -> None:
        picked = await select_fallback_model(
            current="a",
            tried=["b"],
            chain=["a", "b", "c", "d"],
            enabled={"a", "b", "d", "e"},
            reason=FAILOVER_REASON_RATE_LIMITED,
            window_of=await _windows({}),
        )
        self.assertEqual(picked, "d")

    async def test_empty_chain_picks_random_untried_enabled(self) -> None:
        picked = await select_fallback_model(
            current="a",
            tried=["b"],
            chain=[],
            enabled={"a", "b", "c", "d"},
            reason=FAILOVER_REASON_TRANSIENT_EXHAUSTED,
            window_of=await _windows({}),
            rng=random.Random(0),
        )
        self.assertIn(picked, {"c", "d"})

    async def test_exhausted_chain_falls_back_to_random_pool(self) -> None:
        picked = await select_fallback_model(
            current="a",
            tried=["b"],
            chain=["b"],
            enabled={"a", "b", "z"},
            reason=FAILOVER_REASON_TRANSIENT_EXHAUSTED,
            window_of=await _windows({}),
        )
        self.assertEqual(picked, "z")

    async def test_model_unavailable_never_uses_random_pool(self) -> None:
        picked = await select_fallback_model(
            current="a",
            tried=["b"],
            chain=["b"],
            enabled={"a", "b", "z"},
            reason=FAILOVER_REASON_MODEL_UNAVAILABLE,
            window_of=await _windows({}),
        )
        self.assertIsNone(picked)

    async def test_preferred_candidates_come_before_chain(self) -> None:
        picked = await select_fallback_model(
            current="a",
            tried=[],
            chain=["c"],
            enabled={"a", "c", "succ"},
            reason=FAILOVER_REASON_MODEL_UNAVAILABLE,
            window_of=await _windows({}),
            preferred=["succ", "gone"],
        )
        self.assertEqual(picked, "succ")
        next_pick = await select_fallback_model(
            current="a",
            tried=["succ"],
            chain=["c"],
            enabled={"a", "c", "succ"},
            reason=FAILOVER_REASON_MODEL_UNAVAILABLE,
            window_of=await _windows({}),
            preferred=["succ", "gone"],
        )
        self.assertEqual(next_pick, "c")  # 不在目录里的优先候选跳过，接着走兜底链

    async def test_pool_excluded_keys_stay_out_of_random_pool_only(self) -> None:
        window_of = await _windows({})
        random_pick = await select_fallback_model(
            current="a",
            tried=[],
            chain=[],
            enabled={"a", "spent", "ok"},
            reason=FAILOVER_REASON_TRANSIENT_EXHAUSTED,
            window_of=window_of,
            pool_excluded={"spent"},
        )
        self.assertEqual(random_pick, "ok")
        chained = await select_fallback_model(
            current="a",
            tried=[],
            chain=["spent"],
            enabled={"a", "spent", "ok"},
            reason=FAILOVER_REASON_TRANSIENT_EXHAUSTED,
            window_of=window_of,
            pool_excluded={"spent"},
        )
        self.assertEqual(chained, "spent")

    async def test_unknown_enabled_list_keeps_chain_but_no_random(self) -> None:
        window_of = await _windows({})
        picked = await select_fallback_model(
            current="a", tried=[], chain=["b"], enabled=set(), reason="rate_limited", window_of=window_of
        )
        self.assertEqual(picked, "b")
        none = await select_fallback_model(
            current="a", tried=["b"], chain=["b"], enabled=set(), reason="rate_limited", window_of=window_of
        )
        self.assertIsNone(none)

    async def test_context_overflow_prefers_bigger_window(self) -> None:
        window_of = await _windows({"a": 200_000, "small": 128_000, "big": 1_000_000, "mid": 400_000})
        in_chain = await select_fallback_model(
            current="a",
            tried=[],
            chain=["small", "mid"],
            enabled={"a", "small", "mid", "big"},
            reason=FAILOVER_REASON_CONTEXT_OVERFLOW,
            window_of=window_of,
        )
        self.assertEqual(in_chain, "mid")
        from_pool = await select_fallback_model(
            current="a",
            tried=[],
            chain=["small"],
            enabled={"a", "small", "mid", "big"},
            reason=FAILOVER_REASON_CONTEXT_OVERFLOW,
            window_of=window_of,
        )
        self.assertEqual(from_pool, "big")
        nothing_bigger = await select_fallback_model(
            current="big",
            tried=[],
            chain=["small"],
            enabled={"a", "small", "mid", "big"},
            reason=FAILOVER_REASON_CONTEXT_OVERFLOW,
            window_of=window_of,
        )
        self.assertIsNone(nothing_bigger)


class InvokeWithFailoverTests(unittest.IsolatedAsyncioTestCase):
    async def _run(self, behaviour: dict[str, Exception | str], *, chain: list[str], tried: list[str] | None = None):
        calls: list[str] = []

        async def invoke(model: str) -> str:
            calls.append(model)
            outcome = behaviour[model]
            if isinstance(outcome, Exception):
                raise outcome
            return outcome

        emit = AsyncMock()
        with patch.object(model_failover, "emit_custom_event", emit):
            result = await invoke_with_failover(
                invoke,
                model_id="a",
                tried=tried or [],
                source="agent",
                window_of=await _windows({}),
                event_fields={"worker_id": "w1"},
                enabled_loader=AsyncMock(return_value=set(behaviour)),
                chain_loader=lambda: chain,
            )
        return result, calls, emit

    async def test_success_without_failover_emits_nothing(self) -> None:
        (resp, model, failed), calls, emit = await self._run({"a": "ok"}, chain=["b"])
        self.assertEqual((resp, model, failed, calls), ("ok", "a", [], ["a"]))
        emit.assert_not_awaited()

    async def test_switches_along_chain_and_emits_events(self) -> None:
        behaviour = {"a": _http(404, "MODEL_NOT_FOUND"), "b": _http(429), "c": "ok"}
        (resp, model, failed), calls, emit = await self._run(behaviour, chain=["b", "c"])
        self.assertEqual((resp, model), ("ok", "c"))
        self.assertEqual(calls, ["a", "b", "c"])
        self.assertEqual(failed, ["a", "b"])
        payloads = [c.args[1] for c in emit.await_args_list]
        self.assertTrue(all(c.args[0] == CUSTOM_EVENT_MODEL_FAILOVER for c in emit.await_args_list))
        self.assertEqual(
            [(p["from_model"], p["to_model"], p["reason"]) for p in payloads],
            [("a", "b", FAILOVER_REASON_MODEL_UNAVAILABLE), ("b", "c", FAILOVER_REASON_RATE_LIMITED)],
        )
        self.assertEqual(payloads[0]["source"], "agent")
        self.assertEqual(payloads[0]["worker_id"], "w1")
        # 前端回复标签取最后一帧的 to_model：它必须就是实际应答的模型。
        self.assertEqual(payloads[-1]["to_model"], model)

    async def test_non_switchable_error_raises_immediately(self) -> None:
        behaviour = {"a": _http(401, "DESKTOP_TOKEN_EXPIRED"), "b": "ok"}
        with self.assertRaises(BackendProxyHttpError):
            await self._run(behaviour, chain=["b"])

    async def test_max_failovers_then_original_failure_path(self) -> None:
        keys = ["a", "b", "c", "d", "e", "f"]
        behaviour: dict[str, Exception | str] = {k: _http(429) for k in keys}
        with self.assertRaises(BackendProxyHttpError) as ctx:
            await self._run(behaviour, chain=keys[1:])
        self.assertEqual(failover_attempts(ctx.exception), keys[1 : 1 + MAX_MODEL_FAILOVERS])

    async def test_sticky_tried_counts_toward_turn_limit(self) -> None:
        behaviour: dict[str, Exception | str] = {"a": _http(429), "b": _http(429), "c": _http(429), "d": "ok"}
        with self.assertRaises(BackendProxyHttpError):
            await self._run(behaviour, chain=["b", "c", "d"], tried=["x", "y", "z"])

    async def test_no_candidate_raises_without_marker(self) -> None:
        with self.assertRaises(BackendProxyHttpError) as ctx:
            await self._run({"a": _http(429)}, chain=[])
        self.assertEqual(failover_attempts(ctx.exception), [])


class ChainStoreAndResetTests(unittest.TestCase):
    def test_store_dedupes_trims_and_caps(self) -> None:
        store = FallbackChainStore()
        keys = [f"m{i}" for i in range(MAX_FALLBACK_CHAIN_LENGTH + 3)]
        saved = store.set([" a ", "a", "", *keys])
        self.assertEqual(saved[0], "a")
        self.assertEqual(len(saved), MAX_FALLBACK_CHAIN_LENGTH)
        self.assertEqual(store.get(), saved)

    def test_reset_fields_return_to_original_model(self) -> None:
        self.assertEqual(
            reset_failover_fields(),
            {STATE_FAILOVER_MODEL: "", STATE_FAILOVER_TRIED_MODELS: [], STATE_FAILOVER_RECHECK_AT: 0.0},
        )


if __name__ == "__main__":
    unittest.main()
