"""`core.frames`：组件的 Anthropic 流事件 → sidecar 内部事件。"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator

from app.llm.core.client import StreamEvent
from app.llm.core.frames import CoreFrameTranslator, atranslate, translate


def _events(frames: list[dict]) -> list[StreamEvent]:
    return [StreamEvent(str(frame.get("type")), frame) for frame in frames]


def _run(frames: list[dict]) -> list[dict]:
    return list(translate(iter(_events(frames))))


_START = {"type": "message_start", "message": {"usage": {"input_tokens": 50, "cache_read_input_tokens": 7}}}
_STOP = [
    {"type": "message_delta", "delta": {"stop_reason": "tool_use"}, "usage": {"output_tokens": 12}},
    {"type": "message_stop"},
]


def test_text_thinking_tool_and_usage() -> None:
    events = _run(
        [
            _START,
            {"type": "ping"},
            {"type": "content_block_start", "index": 0, "content_block": {"type": "thinking", "thinking": ""}},
            {"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": "plan"}},
            {"type": "content_block_delta", "index": 0, "delta": {"type": "signature_delta", "signature": "sig"}},
            {"type": "content_block_stop", "index": 0},
            {"type": "content_block_start", "index": 1, "content_block": {"type": "text", "text": ""}},
            {"type": "content_block_delta", "index": 1, "delta": {"type": "text_delta", "text": "hi"}},
            {
                "type": "content_block_start",
                "index": 2,
                "content_block": {"type": "tool_use", "id": "c1", "name": "read", "input": {}},
            },
            {"type": "content_block_delta", "index": 2, "delta": {"type": "input_json_delta", "partial_json": '{"p":'}},
            {"type": "content_block_delta", "index": 2, "delta": {"type": "input_json_delta", "partial_json": "1}"}},
            {"type": "content_block_stop", "index": 2},
            *_STOP,
        ]
    )
    assert events[0] == {"type": "thinking", "delta": "plan"}
    assert events[1] == {"type": "delta", "delta": "hi"}
    first_tool = events[2]["tool_calls"][0]
    assert first_tool == {"index": 0, "id": "c1", "function": {"arguments": "", "name": "read"}}
    assert [e["tool_calls"][0]["function"] for e in events[3:5]] == [{"arguments": '{"p":'}, {"arguments": "1}"}]
    done = events[-1]
    assert done["type"] == "done"
    assert done["stop_reason"] == "tool_use"
    assert done["usage"] == {"input_tokens": 50, "cache_read_tokens": 7, "output_tokens": 12}
    assert done["thinking_blocks"] == [{"type": "thinking", "thinking": "plan", "signature": "sig"}]


def test_tool_without_argument_deltas_gets_empty_object() -> None:
    events = _run(
        [
            _START,
            {
                "type": "content_block_start",
                "index": 0,
                "content_block": {"type": "tool_use", "id": "c9", "name": "now"},
            },
            {"type": "content_block_stop", "index": 0},
            *_STOP,
        ]
    )
    assert events[1]["tool_calls"][0]["function"] == {"arguments": "{}"}


def test_redacted_thinking_and_late_pricing_kept() -> None:
    events = _run(
        [
            _START,
            {"type": "content_block_start", "index": 0, "content_block": {"type": "redacted_thinking", "data": "xx"}},
            {"type": "content_block_stop", "index": 0},
            *_STOP,
            {"type": "pricing", "pricing": {"currency": "CNY", "total": "0.01"}},
        ],
    )
    assert events == [
        {
            "type": "done",
            "stop_reason": "tool_use",
            "usage": {"input_tokens": 50, "cache_read_tokens": 7, "output_tokens": 12},
            "thinking_blocks": [{"type": "redacted_thinking", "data": "xx"}],
            "pricing": {"currency": "CNY", "total": "0.01"},
        }
    ]


def test_event_name_fills_missing_type_and_async_matches_sync() -> None:
    frames = [
        _START,
        {"index": 0, "delta": {"type": "text_delta", "text": "hi"}},
        *_STOP,
    ]
    events = _events(frames)
    events[1] = StreamEvent("content_block_delta", frames[1])

    async def stream() -> AsyncIterator[StreamEvent]:
        for event in events:
            yield event

    async def collect() -> list[dict]:
        return [item async for item in atranslate(stream())]

    sync = list(translate(iter(events)))
    assert sync[0] == {"type": "delta", "delta": "hi"}
    assert sync[-1]["type"] == "done"
    assert asyncio.run(collect()) == sync


def test_frames_after_finish_are_ignored() -> None:
    translator = CoreFrameTranslator()
    for event in _events([_START, *_STOP]):
        translator.feed_event(event)
    assert translator.finish()[0]["type"] == "done"
    assert (
        translator.feed({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "x"}}) == []
    )


def test_truncated_stream_produces_no_done() -> None:
    events = _run([_START, {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "par"}}])
    assert events == [{"type": "delta", "delta": "par"}]


def test_max_tokens_stop_becomes_truncation_error_not_done() -> None:
    """和 DAB 同口径：输出上限截断不是完成，出 `max_tokens_truncated` 错误、不出 done，sidecar 走分块纠偏。"""
    from app.agent.llm_retry import classify_llm_error, classify_truncation_repairable
    from app.llm.proxy.errors import error_from_event

    for body in ([], [{"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": "par"}}]):
        events = _run(
            [
                _START,
                *body,
                {"type": "message_delta", "delta": {"stop_reason": "max_tokens"}, "usage": {"output_tokens": 16}},
                {"type": "message_stop"},
            ]
        )
        assert all(event["type"] != "done" for event in events)
        error = events[-1]
        assert error["type"] == "error" and error["code"] == "max_tokens_truncated"
        assert error["retryable"] is False
        exc = error_from_event(error)
        assert classify_truncation_repairable(exc) is True
        assert classify_llm_error(exc) is False


def test_error_frame_is_flattened_with_inferred_retryable() -> None:
    events = _run(
        [
            {
                "type": "error",
                "error": {"type": "overloaded_error", "message": "busy", "status_code": 529, "internal_retried": True},
            }
        ]
    )
    assert events == [
        {
            "type": "error",
            "code": "overloaded_error",
            "status": 529,
            "message": "busy",
            "internal_retried": True,
            "retryable": True,
        }
    ]


def test_origin_not_trusted_is_never_retryable() -> None:
    frame = {
        "type": "error",
        "error": {"type": "api_error", "code": "ORIGIN_NOT_TRUSTED", "status_code": 503, "message": "m"},
    }
    (event,) = _run([frame])
    assert event["code"] == "ORIGIN_NOT_TRUSTED"
    assert event["retryable"] is False
