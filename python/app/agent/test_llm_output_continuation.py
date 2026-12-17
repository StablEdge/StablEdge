"""写到输出上限时的自动续写（P-040c）：① 续写合并、③ 降档重发、用满 / 空段收尾、用量补记。"""

from __future__ import annotations

import unittest
from typing import Any
from unittest.mock import AsyncMock, patch

from app.agent import llm_output_continuation as cont
from app.agent.constants import (
    CONTINUE_OUTPUT_PROMPT,
    MAX_OUTPUT_CONTINUATIONS,
    MAX_THINKING_DOWNGRADES,
)
from app.agent.eventbus.names import CUSTOM_EVENT_OUTPUT_LIMIT_REACHED, CUSTOM_EVENT_OUTPUT_LIMIT_STATUS
from app.agent.eventbus.scope import continuation_now
from app.agent.llm_retry_codes import CUSTOM_EVENT_LLM_ATTEMPT_RETRACT
from app.agent.slot_effort import lower_effort
from app.llm.core.constants import CODE_MAX_TOKENS_TRUNCATED
from app.llm.model_catalog import CatalogModel, _models_of
from app.llm.proxy.constants import (
    MAX_TOKENS_STOP_DONE,
    PARAM_REASONING_EFFORT,
    PARAM_THINKING,
    STOP_REASON_MAX_TOKENS,
    THINKING_DISABLED,
)
from app.llm.proxy.errors import BackendProxyHttpError
from app.llm.proxy.output_limit import current_max_tokens_stop
from app.primitives.messages import AIMessage, HumanMessage, SystemMessage

MODEL = "vendor-neutral/model-a"
EFFORT_MENU = (("low", "Low"), ("medium", "Medium"), ("high", "High"))
USAGE = {"input_tokens": 100, "output_tokens": 50, "total_tokens": 150}


class _Llm:
    """记录绑定参数的假模型。"""

    def __init__(self, kwargs: dict[str, Any] | None = None) -> None:
        self.kwargs = dict(kwargs or {})

    def bind(self, **kwargs: Any) -> _Llm:
        return _Llm({**self.kwargs, **kwargs})

    async def ainvoke(self, messages: list[Any]) -> AIMessage:
        raise AssertionError("由 _Invoker 代发，不应直接调用")


def _reply(text: str = "", *, cut: bool = False, tool: bool = False, **extra: Any) -> AIMessage:
    meta = {"stop_reason": STOP_REASON_MAX_TOKENS if cut else "end_turn"}
    calls = [{"name": "read", "args": {}, "id": "c1", "type": "tool_call"}] if tool else []
    return AIMessage(
        content=text, response_metadata=meta, usage_metadata=dict(USAGE), tool_calls=calls, additional_kwargs=extra
    )


class _Invoker:
    def __init__(self, replies: list[AIMessage]) -> None:
        self.replies = list(replies)
        self.calls: list[tuple[_Llm, list[Any], str | None, bool]] = []

    async def __call__(self, ainvoke: Any, messages: list[Any]) -> AIMessage:
        self.calls.append((ainvoke.__self__, messages, current_max_tokens_stop.get(), continuation_now()))
        return self.replies.pop(0)


class OutputContinuationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.events = AsyncMock()
        self.record = patch.object(cont, "record_call_usage").start()
        patch.object(cont, "emit_custom_event", self.events).start()
        self.models = patch.object(
            cont,
            "enabled_models",
            AsyncMock(return_value=[CatalogModel(key=MODEL, name="A", efforts=EFFORT_MENU, default_effort="medium")]),
        ).start()
        self.addCleanup(patch.stopall)
        self.messages = [SystemMessage(content="sys"), HumanMessage(content="写长文")]
        self.scope = cont.ContinuationScope(config={"k": 1}, model_key=MODEL, usage_thread_id="t-1")

    def _event_names(self) -> list[str]:
        return [call.args[0] for call in self.events.await_args_list]

    async def _run(self, replies: list[AIMessage], llm: _Llm | None = None) -> tuple[Any, _Invoker]:
        invoker = _Invoker(replies)
        result = await cont.ainvoke_with_output_continuation(invoker, llm or _Llm(), self.messages, self.scope)
        return result, invoker

    async def test_normal_reply_passes_through_with_done_flag(self) -> None:
        reply = _reply("完整回答")
        result, invoker = await self._run([reply])
        self.assertIs(result, reply)
        self.assertEqual(len(invoker.calls), 1)
        self.assertEqual(invoker.calls[0][2], MAX_TOKENS_STOP_DONE)
        self.assertIsNone(current_max_tokens_stop.get())
        self.events.assert_not_awaited()

    async def test_cut_text_is_continued_and_merged(self) -> None:
        first = _reply("前半", cut=True, thinking="想一", thinking_blocks=[{"type": "thinking", "signature": "s1"}])
        second = _reply("后半", thinking="想二", thinking_blocks=[{"type": "thinking", "signature": "s2"}])
        result, invoker = await self._run([first, second])

        self.assertEqual(result.content, "前半后半")
        self.assertEqual(result.id, first.id)
        self.assertEqual(result.additional_kwargs["thinking"], "想一想二")
        self.assertEqual([b["signature"] for b in result.additional_kwargs["thinking_blocks"]], ["s1", "s2"])
        self.assertEqual(result.response_metadata["stop_reason"], "end_turn")

        self.assertFalse(invoker.calls[0][3])
        _, request, flag, continuation = invoker.calls[1]
        self.assertTrue(continuation)
        self.assertFalse(continuation_now())
        self.assertEqual(flag, MAX_TOKENS_STOP_DONE)
        self.assertEqual(request[:2], self.messages)
        self.assertEqual(request[2].content, "前半")
        self.assertEqual(request[2].additional_kwargs["thinking_blocks"][0]["signature"], "s1")
        self.assertEqual(request[3].content, CONTINUE_OUTPUT_PROMPT)

        self.assertEqual(self._event_names(), ["usage_update", CUSTOM_EVENT_OUTPUT_LIMIT_STATUS])
        self.assertEqual(self.events.await_args_list[0].args[1]["call_tokens"] > 0, True)
        self.assertNotIn("context_tokens", self.events.await_args_list[0].args[1])
        self.assertEqual(self.events.await_args_list[1].args[1], {"text": "@i18n:status.llmContinuation"})
        self.record.assert_called_once()
        self.assertEqual(self.record.call_args.kwargs["thread_id"], "t-1")

    async def test_cut_reply_with_tool_calls_is_returned_as_is(self) -> None:
        reply = _reply("先读文件", cut=True, tool=True)
        result, invoker = await self._run([reply])
        self.assertIs(result, reply)
        self.assertEqual(len(invoker.calls), 1)

    async def test_exhausted_continuations_finish_normally_with_notice(self) -> None:
        replies = [_reply(f"段{i}", cut=True) for i in range(MAX_OUTPUT_CONTINUATIONS + 1)]
        result, invoker = await self._run(replies)
        self.assertEqual(len(invoker.calls), MAX_OUTPUT_CONTINUATIONS + 1)
        self.assertEqual(result.content, "".join(f"段{i}" for i in range(MAX_OUTPUT_CONTINUATIONS + 1)))
        self.assertEqual(self._event_names()[-1], CUSTOM_EVENT_OUTPUT_LIMIT_REACHED)
        self.assertEqual(self.record.call_count, MAX_OUTPUT_CONTINUATIONS)

    async def test_empty_continuation_segment_stops_without_downgrade(self) -> None:
        result, invoker = await self._run([_reply("前半", cut=True), _reply("", cut=True)])
        self.assertEqual(len(invoker.calls), 2)
        self.assertEqual(result.content, "前半")
        self.assertEqual(self._event_names()[-1], CUSTOM_EVENT_OUTPUT_LIMIT_REACHED)
        self.assertNotIn(CUSTOM_EVENT_LLM_ATTEMPT_RETRACT, self._event_names())

    async def test_thinking_only_cut_downgrades_one_level(self) -> None:
        llm = _Llm({PARAM_THINKING: "enabled", PARAM_REASONING_EFFORT: "high"})
        result, invoker = await self._run([_reply("", cut=True), _reply("答案")], llm)
        self.assertEqual(result.content, "答案")
        retried, _, _, continuation = invoker.calls[1]
        self.assertEqual(retried.kwargs[PARAM_REASONING_EFFORT], "medium")
        self.assertFalse(continuation)
        names = self._event_names()
        self.assertEqual(names, ["usage_update", CUSTOM_EVENT_LLM_ATTEMPT_RETRACT, CUSTOM_EVENT_OUTPUT_LIMIT_STATUS])
        self.assertEqual(self.events.await_args_list[1].args[1], {"code": CODE_MAX_TOKENS_TRUNCATED})
        self.assertEqual(
            self.events.await_args_list[2].args[1],
            {"text": f"@i18n:status.llmThinkingDowngrade:1:{MAX_THINKING_DOWNGRADES}"},
        )

    async def test_unbound_effort_downgrades_from_catalog_default(self) -> None:
        _, invoker = await self._run([_reply("", cut=True), _reply("答案")])
        self.assertEqual(invoker.calls[1][0].kwargs[PARAM_REASONING_EFFORT], "low")

    async def test_downgraded_llm_is_kept_for_continuations(self) -> None:
        llm = _Llm({PARAM_REASONING_EFFORT: "high"})
        _, invoker = await self._run([_reply("", cut=True), _reply("前半", cut=True), _reply("后半")], llm)
        continued, _, _, continuation = invoker.calls[2]
        self.assertEqual(continued.kwargs[PARAM_REASONING_EFFORT], "medium")
        self.assertTrue(continuation)

    async def test_no_lower_effort_raises_truncated(self) -> None:
        llm = _Llm({PARAM_REASONING_EFFORT: "low"})
        with self.assertRaises(BackendProxyHttpError) as caught:
            await self._run([_reply("", cut=True)], llm)
        self.assertEqual(caught.exception.info.code, CODE_MAX_TOKENS_TRUNCATED)

    async def test_thinking_disabled_raises_truncated(self) -> None:
        llm = _Llm({PARAM_THINKING: THINKING_DISABLED})
        with self.assertRaises(BackendProxyHttpError) as caught:
            await self._run([_reply("", cut=True)], llm)
        self.assertEqual(caught.exception.info.code, CODE_MAX_TOKENS_TRUNCATED)
        self.models.assert_not_awaited()

    async def test_downgrades_are_capped(self) -> None:
        self.models.return_value = [
            CatalogModel(key=MODEL, name="A", efforts=(*EFFORT_MENU, ("max", "Max")), default_effort="max")
        ]
        replies = [_reply("", cut=True) for _ in range(MAX_THINKING_DOWNGRADES + 1)]
        with self.assertRaises(BackendProxyHttpError) as caught:
            await self._run(replies)
        self.assertEqual(caught.exception.info.code, CODE_MAX_TOKENS_TRUNCATED)
        self.assertEqual(self._event_names().count(CUSTOM_EVENT_LLM_ATTEMPT_RETRACT), MAX_THINKING_DOWNGRADES)

    async def test_unknown_model_raises_truncated(self) -> None:
        self.models.return_value = []
        with self.assertRaises(BackendProxyHttpError) as caught:
            await self._run([_reply("", cut=True)])
        self.assertEqual(caught.exception.info.code, CODE_MAX_TOKENS_TRUNCATED)


class EffortHelpersTests(unittest.TestCase):
    def test_lower_effort_picks_highest_below_current(self) -> None:
        self.assertEqual(lower_effort(["low", "high", "max"], "max"), "high")
        self.assertEqual(lower_effort(["low", "high"], "high"), "low")
        self.assertIsNone(lower_effort(["low", "high"], "low"))
        self.assertIsNone(lower_effort(["low", "high"], "default"))
        self.assertIsNone(lower_effort(["low"], None))

    def test_catalog_default_effort(self) -> None:
        efforts = [{"id": "low"}, {"id": "high", "is_default": True}]
        models = _models_of(
            [
                {"model_key": "a", "thinking_efforts": efforts, "thinking_effort": {"id": "low"}},
                {"model_key": "b", "thinking_efforts": efforts},
                {"model_key": "c", "thinking_efforts": [{"id": "low"}], "thinking_effort": {"id": "max"}},
            ]
        )
        self.assertEqual([m.default_effort for m in models], ["low", "high", ""])


if __name__ == "__main__":
    unittest.main()
