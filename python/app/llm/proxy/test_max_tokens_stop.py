"""输出上限照常收尾（P-040c）的传输层：请求字段、组件帧、流式 done、非流式与降级 chunk 都带出 ``stop_reason``。"""

from __future__ import annotations

import pytest

from app.llm.core.client import StreamEvent
from app.llm.core.frames import translate
from app.llm.proxy.constants import MAX_TOKENS_STOP_DONE, MAX_TOKENS_STOP_FIELD, STOP_REASON_MAX_TOKENS
from app.llm.proxy.errors import BackendProxyHttpError
from app.llm.proxy.output_limit import (
    current_max_tokens_stop,
    max_tokens_stop,
    normalize_stop_reason,
    stop_reason_of,
)
from app.llm.proxy.request import _build_request_payload
from app.llm.proxy.skill_skipped import fallback_chunk
from app.llm.proxy.stream_events import _STREAM_DONE, _chat_result_from_generate_data, _iter_event_chunks
from app.primitives.messages import AIMessage, HumanMessage

MODEL = "vendor-neutral/model-a"
_CUT_FRAMES = [
    {"type": "message_start", "message": {"usage": {"input_tokens": 5}}},
    {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
    {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "par"}},
    {"type": "message_delta", "delta": {"stop_reason": STOP_REASON_MAX_TOKENS}, "usage": {"output_tokens": 16}},
    {"type": "message_stop"},
]


def _chunks(events: list[dict]) -> list:
    acc: dict[int, dict] = {}
    out: list = []
    for event in events:
        out.extend(chunk for chunk, _ in _iter_event_chunks(event, acc))
    return out


def test_payload_carries_flag_only_inside_scope() -> None:
    messages = [HumanMessage(content="hi")]
    assert MAX_TOKENS_STOP_FIELD not in _build_request_payload(MODEL, messages, {}, None)
    with max_tokens_stop(MAX_TOKENS_STOP_DONE):
        payload = _build_request_payload(MODEL, messages, {}, None)
    assert payload[MAX_TOKENS_STOP_FIELD] == MAX_TOKENS_STOP_DONE
    assert current_max_tokens_stop.get() is None


def test_component_frames_finish_normally_when_flag_is_done() -> None:
    events = [StreamEvent(str(frame["type"]), frame) for frame in _CUT_FRAMES]
    out = list(translate(iter(events), max_tokens_stop=MAX_TOKENS_STOP_DONE))
    assert out[0] == {"type": "delta", "delta": "par"}
    assert out[-1]["type"] == "done" and out[-1]["stop_reason"] == STOP_REASON_MAX_TOKENS


def test_stream_done_with_max_tokens_yields_stop_reason() -> None:
    chunks = _chunks([{"type": "delta", "delta": "par"}, {"type": "done", "stop_reason": STOP_REASON_MAX_TOKENS}])
    assert chunks[-1] is _STREAM_DONE
    message = chunks[0].message
    for chunk in chunks[1:-1]:
        message = message + chunk.message
    assert message.content == "par"
    assert stop_reason_of(message) == STOP_REASON_MAX_TOKENS


def test_stream_done_with_incomplete_tool_args_raises_truncated() -> None:
    tool_delta = {
        "type": "delta",
        "tool_calls": [{"index": 0, "id": "c1", "function": {"name": "read", "arguments": '{"path": "a'}}],
    }
    with pytest.raises(BackendProxyHttpError) as caught:
        _chunks([tool_delta, {"type": "done", "stop_reason": STOP_REASON_MAX_TOKENS}])
    assert caught.value.info.code == "max_tokens_truncated"


def test_non_stream_finish_reason_maps_to_stop_reason() -> None:
    data = {"choices": [{"message": {"content": "par"}, "finish_reason": STOP_REASON_MAX_TOKENS}]}
    assert stop_reason_of(_chat_result_from_generate_data(data).generations[0].message) == STOP_REASON_MAX_TOKENS
    top = {"choices": [{"message": {"content": "par"}}], "stop_reason": STOP_REASON_MAX_TOKENS}
    assert stop_reason_of(_chat_result_from_generate_data(top).generations[0].message) == STOP_REASON_MAX_TOKENS


@pytest.mark.parametrize("raw", ["length", "MAX_TOKENS", "max_output_tokens", "model_context_window_exceeded"])
def test_truncation_synonyms_normalize_to_max_tokens(raw: str) -> None:
    assert normalize_stop_reason(raw) == STOP_REASON_MAX_TOKENS
    chunks = _chunks([{"type": "delta", "delta": "par"}, {"type": "done", "stop_reason": raw}])
    assert stop_reason_of(chunks[-2].message) == STOP_REASON_MAX_TOKENS
    data = {"choices": [{"message": {"content": "par"}, "finish_reason": raw}]}
    assert stop_reason_of(_chat_result_from_generate_data(data).generations[0].message) == STOP_REASON_MAX_TOKENS
    frames = [*_CUT_FRAMES[:3], {"type": "message_delta", "delta": {"stop_reason": raw}}, _CUT_FRAMES[-1]]
    out = list(translate(iter(StreamEvent(str(f["type"]), f) for f in frames)))
    assert out[-1]["code"] == "max_tokens_truncated"


def test_other_stop_reasons_pass_through() -> None:
    assert normalize_stop_reason("end_turn") == "end_turn"
    assert normalize_stop_reason(None) is None and normalize_stop_reason("") is None


def test_fallback_chunk_keeps_stop_reason_usage_and_thinking_blocks() -> None:
    blocks = [{"type": "thinking", "thinking": "t", "signature": "s"}]
    message = AIMessage(
        content="par",
        response_metadata={"stop_reason": STOP_REASON_MAX_TOKENS},
        usage_metadata={"input_tokens": 3, "output_tokens": 4, "total_tokens": 7},
        additional_kwargs={"thinking_blocks": blocks},
    )
    chunk = fallback_chunk(message).message
    assert stop_reason_of(chunk) == STOP_REASON_MAX_TOKENS
    assert chunk.usage_metadata["total_tokens"] == 7
    assert chunk.additional_kwargs["thinking_blocks"] == blocks
