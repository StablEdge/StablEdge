"""压缩摘要沿用主请求前缀：命中条件、缓存身份、各种退回独立摘要的情形。"""

from __future__ import annotations

import asyncio
import unittest
from unittest.mock import patch

from app.agent.context import compact as compact_mod
from app.agent.context import compact_main_prefix as prefix_mod
from app.agent.context.compact import (
    SUMMARY_PATH_MAIN_PREFIX,
    compact_conversation,
)
from app.agent.context.compact_main_prefix import (
    MAIN_PREFIX_PREAMBLE,
    MainPrefixRequest,
    fits_main_prefix,
    response_text,
    summarize_with_main_prefix,
)
from app.agent.context.config import MAIN_PREFIX_COMPACT_HEADROOM_TOKENS
from app.agent.eventbus.scope import hidden_now
from app.agent.llm_retry import LLMRetryExhausted
from app.llm.proxy.context import current_cache_epoch, current_conversation_id, wire_cache_affinity
from app.primitives.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage

SUMMARY = "<handoff_state>\n1. User Goal: ship it\n</handoff_state>"


class _RecordingLLM:
    def __init__(self, reply: AIMessage | Exception) -> None:
        self.reply = reply
        self.calls: list[dict] = []

    async def ainvoke(self, messages, config=None):
        self.calls.append(
            {
                "messages": list(messages),
                "config": config,
                "namespace": current_conversation_id.get(),
                "epoch": current_cache_epoch.get(),
                "affinity": wire_cache_affinity(),
                "hidden": hidden_now(),
            }
        )
        if isinstance(self.reply, Exception):
            raise self.reply
        return self.reply


class _Engine:
    def __init__(self, llm: _RecordingLLM) -> None:
        self.llm = llm

    async def get_model(self, _model_id):
        return self.llm


def _wire() -> list:
    return [
        HumanMessage(content="修登录 bug"),
        AIMessage(content="", tool_calls=[{"name": "grep", "args": {}, "id": "c1"}]),
        ToolMessage(content="3 matches", tool_call_id="c1"),
    ]


def _request(llm: _RecordingLLM, **overrides) -> MainPrefixRequest:
    fields = {
        "llm": llm,
        "system_content": "MAIN SYSTEM",
        "wire_history": _wire(),
        "affinity_conversation_id": "thread-main",
        "affinity_epoch": 7,
    }
    fields.update(overrides)
    return MainPrefixRequest(**fields)


def _summarize(request: MainPrefixRequest, *, tokens_before: int = 1_000, window: int = 200_000):
    return asyncio.run(
        summarize_with_main_prefix(
            request,
            capability=None,
            base_namespace="thread-main",
            model_id="m",
            thread_id="thread-main",
            tokens_before=tokens_before,
            context_window=window,
        )
    )


class SummarizeWithMainPrefixTests(unittest.TestCase):
    def test_sends_the_main_request_unchanged_plus_one_instruction(self) -> None:
        llm = _RecordingLLM(AIMessage(content=SUMMARY))
        resp = _summarize(_request(llm))
        self.assertIsNotNone(resp)
        call = llm.calls[0]
        sent = call["messages"]
        self.assertEqual(sent[0], SystemMessage(content="MAIN SYSTEM"))
        self.assertEqual(sent[1:-1], _wire())
        self.assertIsInstance(sent[-1], HumanMessage)
        self.assertTrue(sent[-1].content.startswith(MAIN_PREFIX_PREAMBLE))
        self.assertIn("<handoff_state>", sent[-1].content)
        # 摘要请求在隐藏 scope 里发：它的 model_* 事件带 hidden，流翻译层不把摘要明文当正文外发。
        self.assertIsNone(call["config"])
        self.assertTrue(call["hidden"])

    def test_guard_namespace_is_isolated_but_cache_key_points_at_the_main_epoch(self) -> None:
        llm = _RecordingLLM(AIMessage(content=SUMMARY))
        _summarize(_request(llm))
        call = llm.calls[0]
        self.assertTrue(call["namespace"].startswith("thread-main:compact:cache:"))
        self.assertEqual(call["epoch"], 1)
        self.assertEqual(call["affinity"], {"conversation_id": "thread-main", "cache_epoch": 7})

    def test_no_affinity_when_the_main_cache_key_is_unknown(self) -> None:
        llm = _RecordingLLM(AIMessage(content=SUMMARY))
        _summarize(_request(llm, affinity_conversation_id=None))
        self.assertIsNone(llm.calls[0]["affinity"])

    def test_skipped_when_it_does_not_fit_or_tool_choice_is_forced(self) -> None:
        llm = _RecordingLLM(AIMessage(content=SUMMARY))
        window = 100_000
        self.assertIsNone(_summarize(_request(llm), tokens_before=window, window=window))
        self.assertIsNone(_summarize(_request(llm, forced_tool_choice=True)))
        self.assertEqual(llm.calls, [])
        self.assertTrue(fits_main_prefix(window - MAIN_PREFIX_COMPACT_HEADROOM_TOKENS, window))
        self.assertFalse(fits_main_prefix(window - MAIN_PREFIX_COMPACT_HEADROOM_TOKENS + 1, window))

    def test_tool_calls_or_empty_text_fall_back(self) -> None:
        tool_reply = AIMessage(content="", tool_calls=[{"name": "grep", "args": {}, "id": "x"}])
        self.assertIsNone(_summarize(_request(_RecordingLLM(tool_reply))))
        self.assertIsNone(_summarize(_request(_RecordingLLM(AIMessage(content="  ")))))

    def test_non_transient_error_falls_back(self) -> None:
        self.assertIsNone(_summarize(_request(_RecordingLLM(ValueError("context too long")))))

    def test_exhausted_retries_propagate(self) -> None:
        exhausted = LLMRetryExhausted(TimeoutError("t"), source="compact", thread_id="t", model_key="m", retries=3)

        async def _raise(*_args, **_kwargs):
            raise exhausted

        with patch.object(prefix_mod, "ainvoke_with_retry", _raise), self.assertRaises(LLMRetryExhausted):
            _summarize(_request(_RecordingLLM(AIMessage(content=SUMMARY))))

    def test_cut_note_follows_the_preamble_when_given(self) -> None:
        llm = _RecordingLLM(AIMessage(content=SUMMARY))
        asyncio.run(
            summarize_with_main_prefix(
                _request(llm),
                capability=None,
                base_namespace="thread-main",
                model_id="m",
                thread_id="thread-main",
                tokens_before=1_000,
                context_window=200_000,
                cut_note="CUT HERE",
            )
        )
        instruction = llm.calls[0]["messages"][-1].content
        self.assertTrue(instruction.startswith(f"{MAIN_PREFIX_PREAMBLE}\n\nCUT HERE\n\n"))

    def test_custom_backoff_surfaces_transient_errors_instead_of_falling_back(self) -> None:
        llm = _RecordingLLM(TimeoutError("read timed out"))
        with self.assertRaises(LLMRetryExhausted):
            asyncio.run(
                summarize_with_main_prefix(
                    _request(llm),
                    capability=None,
                    base_namespace="thread-main",
                    model_id="m",
                    thread_id="thread-main",
                    tokens_before=1_000,
                    context_window=200_000,
                    retry_backoff=(),
                )
            )
        self.assertEqual(len(llm.calls), 1)

    def test_response_text_skips_thinking_blocks(self) -> None:
        reply = AIMessage(content=[{"type": "thinking", "thinking": "hmm"}, {"type": "text", "text": SUMMARY}])
        self.assertEqual(response_text(reply), SUMMARY)


class CompactConversationMainPrefixTests(unittest.TestCase):
    def _compact(self, main_llm: _RecordingLLM, standalone: _RecordingLLM):
        with patch.object(compact_mod, "record_compaction") as record:
            result = asyncio.run(
                compact_conversation(
                    _wire(),
                    _Engine(standalone),
                    state={},
                    model_id="m",
                    context_window=200_000,
                    main_prefix=_request(main_llm),
                )
            )
        return result, record

    def test_main_prefix_summary_skips_the_standalone_request(self) -> None:
        main_llm = _RecordingLLM(AIMessage(content=SUMMARY))
        standalone = _RecordingLLM(AIMessage(content="<handoff_state>standalone</handoff_state>"))
        result, record = self._compact(main_llm, standalone)
        self.assertFalse(result.failed)
        self.assertIn("ship it", result.summary_text)
        self.assertEqual(standalone.calls, [])
        self.assertEqual(record.call_args.kwargs["diagnostics"]["summary_path"], SUMMARY_PATH_MAIN_PREFIX)

    def test_unusable_main_prefix_reply_falls_back_without_counting_a_failure(self) -> None:
        main_llm = _RecordingLLM(AIMessage(content="", tool_calls=[{"name": "grep", "args": {}, "id": "x"}]))
        standalone = _RecordingLLM(AIMessage(content="<handoff_state>standalone</handoff_state>"))
        result, _ = self._compact(main_llm, standalone)
        self.assertFalse(result.failed)
        self.assertIn("standalone", result.summary_text)
        self.assertEqual(len(standalone.calls), 1)


if __name__ == "__main__":
    unittest.main()
