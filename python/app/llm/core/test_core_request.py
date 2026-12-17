"""`core.request` / `core.response`：DAB 形状 ↔ Anthropic Messages 的转换口径。"""

from __future__ import annotations

import json

from app.llm.core import constants as c
from app.llm.core.client import CallContext
from app.llm.core.request import anthropic_tool, anthropic_tool_choice, call_context, messages_body
from app.llm.core.response import generate_data, merge_usage, wire_usage


def _payload(messages, *, params=None, extra=None, conversation_id="thread-1"):
    return {
        "model_key": "m-1",
        "messages": messages,
        "params": params or {},
        "extra": extra or {},
        "conversation_id": conversation_id,
        "quota_request_id": "q-1",
        "cache_epoch": "3",
    }


def test_system_and_dab_only_fields_are_not_sent() -> None:
    body = messages_body(_payload([{"role": "system", "content": "S"}, {"role": "user", "content": "hi"}]), stream=True)
    assert body == {"model": "m-1", "messages": [{"role": "user", "content": "hi"}], "stream": True, "system": "S"}


def test_tool_round_trip_keeps_thinking_and_merges_parallel_results() -> None:
    thinking = [
        {"type": "thinking", "thinking": "", "signature": "sig-only"},
        {"type": "redacted_thinking", "data": "opaque"},
    ]
    calls = [
        {"id": "c1", "type": "function", "function": {"name": "read", "arguments": '{"p": 1}'}},
        {"id": "", "type": "function", "function": {"name": "dropped", "arguments": "{}"}},
        {"id": "c2", "type": "function", "function": {"name": "list", "arguments": ""}},
    ]
    body = messages_body(
        _payload(
            [
                {"role": "user", "content": "go"},
                {"role": "assistant", "content": "let me", "tool_calls": calls, "thinking_blocks": thinking},
                {"role": "tool", "tool_call_id": "c1", "content": "r1"},
                {"role": "tool", "tool_call_id": "c2", "content": "r2"},
                {"role": "tool", "content": "orphan"},
            ]
        ),
        stream=False,
    )
    assistant = body["messages"][1]["content"]
    assert [b["type"] for b in assistant] == ["thinking", "redacted_thinking", "text", "tool_use", "tool_use"]
    assert assistant[3] == {"type": "tool_use", "id": "c1", "name": "read", "input": {"p": 1}}
    assert assistant[4]["input"] == {}
    results = body["messages"][2]["content"]
    assert [r["tool_use_id"] for r in results] == ["c1", "c2"]
    assert body["messages"][3] == {"role": "user", "content": "orphan"}


def test_params_tools_and_choice_are_translated() -> None:
    tool = {"type": "function", "function": {"name": "read", "description": "d", "parameters": {"type": "object"}}}
    body = messages_body(
        _payload(
            [{"role": "user", "content": "x"}],
            params={"thinking": "disabled", "reasoning_effort": "HIGH", "temperature": 0, "stop": ["\n"]},
            extra={"tools": [tool, {"bogus": 1}], "tool_choice": "required"},
        ),
        stream=False,
    )
    assert body["thinking"] == {"type": "disabled"}
    assert body["reasoning_effort"] == "high"
    assert body["temperature"] == 0
    assert body["stop_sequences"] == ["\n"]
    assert body["tools"] == [{"name": "read", "description": "d", "input_schema": {"type": "object"}}]
    assert body["tool_choice"] == {"type": "any"}


def test_tool_choice_shapes() -> None:
    assert anthropic_tool_choice({"type": "function", "function": {"name": "t"}}) == {"type": "tool", "name": "t"}
    assert anthropic_tool_choice("none") == {"type": "none"}
    assert anthropic_tool_choice("weird") is None
    assert anthropic_tool({"name": "t", "input_schema": {}}) == {"name": "t", "input_schema": {}, "description": ""}


def test_image_data_url_becomes_base64_source() -> None:
    content = [{"type": "image_url", "image_url": {"url": "data:image/bmp;base64,QUJD"}}, {"type": "text", "text": "?"}]
    body = messages_body(_payload([{"role": "user", "content": content}]), stream=False)
    image = body["messages"][0]["content"][0]
    assert image["source"] == {"type": "base64", "media_type": c.FALLBACK_IMAGE_MEDIA, "data": "QUJD"}


def test_call_context_carries_usage_attribution() -> None:
    ctx = call_context(_payload([], extra={"purpose": "thread_title"}))
    assert ctx == CallContext(caller="thread-1", purpose="thread_title")


def test_memory_maintenance_is_metered_by_host_call_id() -> None:
    extra = {"purpose": c.PURPOSE_MEMORY_MAINTENANCE, "caller": "mem:call-01.A_b"}
    assert call_context(_payload([], extra=extra)) == CallContext(
        caller="mem:call-01.A_b", purpose=c.PURPOSE_MEMORY_MAINTENANCE
    )
    # 只有记忆维护认 caller；别的用途带了也照旧按会话记。
    assert call_context(_payload([], extra={"purpose": "flow_llm", "caller": "x"})).caller == "thread-1"


def test_memory_caller_that_is_missing_or_malformed_falls_back_to_conversation() -> None:
    for bad in (None, "", "a" * 129, "has space", "中文", "a/b", 7):
        extra = {"purpose": c.PURPOSE_MEMORY_MAINTENANCE, "caller": bad}
        assert call_context(_payload([], extra=extra)).caller == "thread-1"
    edge = {"purpose": c.PURPOSE_MEMORY_MAINTENANCE, "caller": "a" * 128}
    assert call_context(_payload([], extra=edge)).caller == "a" * 128


def test_expected_revision_is_passed_only_for_memory_maintenance() -> None:
    revision = "sha256:" + "0f" * 32
    memory = {"purpose": c.PURPOSE_MEMORY_MAINTENANCE, "caller": "mem:1", c.EXTRA_EXPECTED_CONFIG_REVISION: revision}
    assert call_context(_payload([], extra=memory)).expected_config_revision == revision
    other = {"purpose": "flow_llm", c.EXTRA_EXPECTED_CONFIG_REVISION: revision}
    assert call_context(_payload([], extra=other)).expected_config_revision == ""
    for bad in ("sha256:" + "A" * 64, "sha256:" + "a" * 63, "a" * 64, 7):
        extra = {**memory, c.EXTRA_EXPECTED_CONFIG_REVISION: bad}
        assert call_context(_payload([], extra=extra)).expected_config_revision == ""


def test_attempt_cap_is_passed_only_for_memory_maintenance() -> None:
    memory = {"purpose": c.PURPOSE_MEMORY_MAINTENANCE, "caller": "mem:1", c.EXTRA_MAX_UPSTREAM_ATTEMPTS: 4}
    assert call_context(_payload([], extra=memory)).max_upstream_attempts == 4
    other = {"purpose": "flow_llm", c.EXTRA_MAX_UPSTREAM_ATTEMPTS: 4}
    assert call_context(_payload([], extra=other)).max_upstream_attempts is None
    for bad in (0, -1, True, "4", 2.0, None):
        extra = {**memory, c.EXTRA_MAX_UPSTREAM_ATTEMPTS: bad}
        assert call_context(_payload([], extra=extra)).max_upstream_attempts is None


def test_non_stream_response_becomes_dab_shape() -> None:
    data = generate_data(
        {
            "model": "m-1",
            "stop_reason": "tool_use",
            "content": [
                {"type": "thinking", "thinking": "hmm", "signature": "s"},
                {"type": "text", "text": "a"},
                {"type": "text", "text": "b"},
                {"type": "tool_use", "id": "c1", "name": "read", "input": {"p": "中"}},
            ],
            "usage": {
                "input_tokens": 10,
                "output_tokens": 3,
                "cache_read_input_tokens": 4,
                "input_tokens_include_cache": True,
            },
        }
    )
    message = data["choices"][0]["message"]
    assert message["content"] == "ab"
    assert json.loads(message["tool_calls"][0]["function"]["arguments"]) == {"p": "中"}
    assert message["thinking_blocks"] == [{"type": "thinking", "thinking": "hmm", "signature": "s"}]
    assert data["usage"] == {
        "input_tokens": 10,
        "output_tokens": 3,
        "cache_read_tokens": 4,
        "input_tokens_include_cache": True,
    }


def test_usage_merge_takes_maximum() -> None:
    usage: dict = {}
    merge_usage(usage, {"input_tokens": 100, "output_tokens": 1})
    merge_usage(usage, {"input_tokens": 0, "output_tokens": 42, "output_tokens_include_reasoning": False})
    assert usage == {"input_tokens": 100, "output_tokens": 42, "output_tokens_include_reasoning": False}
    assert wire_usage({"input_tokens": True}) is None
