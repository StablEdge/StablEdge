"""插件工具脱敏的回放一致性：运行时 ToolMessage、``tool_result`` 帧（落库）与下一轮回放三处同一份字节。

只遮凭据、不遮邮箱（邮箱是插件业务数据）；执行参数不脱敏，参数里带凭据的那一轮落库的调用与轮内不同，
下一轮起由落库版本接续。单条超限的结果随 ``tool_result`` 帧带 ``model_content``，reminder 帧丢了也能一致回放。
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from typing import Any
from unittest.mock import patch

import pytest

from app.agent.context.tool_budget import MAX_SINGLE_TOOL_RESULT_CHARS
from app.agent.nodes import definition_reminder
from app.agent.nodes import tool_execution as tool_execution_module
from app.agent.nodes import tool_node as tool_node_module
from app.agent.nodes.tool_confirm_result import ToolConfirmationResult
from app.agent.nodes.tool_node import make_tool_node
from app.agent.services import plugin_redaction
from app.agent.services.plugin_redaction import PLUGIN_TOOL_NAMES, redact_tool_value, sanitize_tool_output
from app.api.agent import stream_routes
from app.api.agent.contracts import HistoryItem
from app.api.agent.message_builder import _build_messages
from app.api.agent.sse import SSE
from app.api.agent.stream_event_policy import PLUGIN_TOOL_EVENT_NAMES
from app.api.agent.test_stream_routes import _drain, _DummyGraph, _parse_frames, _quiet_logger
from app.llm.proxy.serialization import _messages_to_dicts
from app.logging_redaction import EMAIL_REDACTED, REDACTED
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from app.primitives.tools import StructuredTool
from app.tools.plugin_worker_tool import PLUGIN_WORKER_TOOL_NAME

USER_TEXT = "查一下联系人"
NEXT_USER_TEXT = "好的"
SECRET = "sk-live-0123456789abcdefghijkl"
EMAIL = "alice@example.com"
PLAIN_ARGS: dict[str, Any] = {"worker_id": "crm", "method": "contacts.list", "params": {"q": "alice"}}
SECRET_ARGS: dict[str, Any] = {**PLAIN_ARGS, "params": {"q": "alice", "api_key": SECRET}}
OUTPUT = json.dumps(
    {"contacts": [{"email": EMAIL, "note": f"Bearer {SECRET} 已过期"}], "access_token": SECRET},
    separators=(",", ":"),
)


def _plugin(output: str, seen: list[dict]) -> StructuredTool:
    async def _run(worker_id: str, method: str, params: dict | None = None) -> str:
        seen.append({"worker_id": worker_id, "method": method, "params": params})
        return output

    return StructuredTool.from_function(coroutine=_run, name=PLUGIN_WORKER_TOOL_NAME, description="插件 Worker")


async def _approve(*_args: Any, **_kwargs: Any) -> ToolConfirmationResult:
    return ToolConfirmationResult()


async def _run_turn(call: dict, output: str) -> tuple[list[BaseMessage], list[dict], list[dict], list[dict]]:
    """真跑 tool_node（审批放行），返回轮内消息、工具实际收到的参数、流层帧与 tool_node 派发的自定义事件。"""
    seen: list[dict] = []
    custom: list[dict] = []
    captured: list[dict] = []
    original = StructuredTool.ainvoke

    async def spy(self, tool_input, config=None, **kwargs):  # noqa: ANN001
        captured.append(dict((config or {}).get("metadata") or {}))
        return await original(self, tool_input, config=config, **kwargs)

    async def record(name, data, **_kwargs):  # noqa: ARG001
        custom.append({"name": name, "data": data})

    node = make_tool_node([_plugin(output, seen)])
    state = {
        "messages": [AIMessage(content="", tool_calls=[call])],
        "tool_results": [],
        "chat_mode": "agent",
        "safety_confirmation_override": False,
    }
    with (
        patch.object(StructuredTool, "ainvoke", spy),
        patch.object(tool_execution_module, "confirm_before_run", _approve),
        patch.object(tool_node_module, "dispatch", record),
        patch.object(definition_reminder, "dispatch", record),
    ):
        update = await node(state, {"metadata": {"thread_id": "t1"}})  # type: ignore[arg-type]
    runtime: list[BaseMessage] = [HumanMessage(content=USER_TEXT), AIMessage(content="", tool_calls=[call])]
    runtime += update["messages"]
    (metadata,) = captured
    events = [
        {"event": "on_tool_start", "name": call["name"], "metadata": metadata, "data": {"input": seen[0]}},
        {"event": "on_tool_end", "name": call["name"], "metadata": metadata, "data": {"output": output}},
    ]
    return runtime, seen, await _frames(events), custom


async def _frames(events: list[dict]) -> list[dict]:
    with patch.object(stream_routes, "drain_agent_outputs", return_value=[]):
        raw = await _drain(
            stream_routes._react_event_stream(
                graph=_DummyGraph(events),
                initial_state={},
                config_dict={},
                cancel_event=asyncio.Event(),
                thread_id="thread",
                mention_users=None,
                user_message_preview="",
                log=_quiet_logger("test.replay.plugin_redaction"),
            )
        )
    return _parse_frames(raw)


def _history(call: dict, frames: list[dict]) -> list[HistoryItem]:
    """前端落库：插件不发流式参数，调用取 tool_start 的 input；结果取 tool_result 的 output / model_content。"""
    start = next(frame for frame in frames if frame["type"] == SSE.TOOL_START)
    result = next(frame for frame in frames if frame["type"] == SSE.TOOL_RESULT)
    history_call = {"id": call["id"], "name": start["tool"], "args": {}, "wire_args": start["input"]}
    return [
        HistoryItem(type="human", role="user", content=USER_TEXT),
        HistoryItem(type="ai", role="assistant", content="", tool_calls=[history_call]),
        HistoryItem(
            type="tool",
            role="tool",
            content=result["output"],
            tool_call_id=call["id"],
            model_content=result.get("model_content"),
        ),
    ]


def _sha(messages: list[dict]) -> list[str]:
    return [hashlib.sha256(json.dumps(m, ensure_ascii=False).encode()).hexdigest() for m in messages]


def _replayed(history: list[HistoryItem], count: int) -> list[dict]:
    return _messages_to_dicts(_build_messages(history, NEXT_USER_TEXT))[:count]


def test_plugin_tool_names_match_the_stream_policy() -> None:
    assert PLUGIN_TOOL_NAMES == PLUGIN_TOOL_EVENT_NAMES


@pytest.mark.asyncio
async def test_credentials_are_masked_and_emails_kept_identically_in_all_three_places() -> None:
    call = {"id": "c-plain", "name": PLUGIN_WORKER_TOOL_NAME, "args": PLAIN_ARGS}
    runtime, _seen, frames, _custom = await _run_turn(call, OUTPUT)
    history = _history(call, frames)
    tool_runtime = next(m for m in runtime if isinstance(m, ToolMessage)).content
    stored = history[2].content
    replayed_tool = _replayed(history, len(runtime))[2]["content"]

    assert tool_runtime == stored == replayed_tool
    for text in (tool_runtime, stored, replayed_tool):
        assert SECRET not in text and REDACTED in text
        assert EMAIL in text and EMAIL_REDACTED not in text
    expected = _messages_to_dicts(runtime)
    assert _sha(_replayed(history, len(expected))) == _sha(expected)


def test_sanitize_is_idempotent_so_the_second_pass_in_the_stream_changes_nothing() -> None:
    once = sanitize_tool_output(OUTPUT)
    assert sanitize_tool_output(once) == once
    text = f"token={SECRET} Bearer {SECRET} {EMAIL}"
    assert sanitize_tool_output(sanitize_tool_output(text)) == sanitize_tool_output(text)


@pytest.mark.asyncio
async def test_credentials_in_args_run_raw_persist_redacted_and_settle_from_the_next_turn(
    caplog: pytest.LogCaptureFixture,
) -> None:
    call = {"id": "c-secret", "name": PLUGIN_WORKER_TOOL_NAME, "args": SECRET_ARGS}
    with caplog.at_level(logging.DEBUG, logger=plugin_redaction.__name__):
        runtime, seen, frames, _custom = await _run_turn(call, OUTPUT)
    assert seen[0]["params"]["api_key"] == SECRET
    start = next(frame for frame in frames if frame["type"] == SSE.TOOL_START)
    assert SECRET not in json.dumps(start, ensure_ascii=False)
    notes = [record.getMessage() for record in caplog.records if record.name == plugin_redaction.__name__]
    assert len(notes) == 1 and call["id"] in notes[0] and SECRET not in notes[0]

    # 这一轮：落库的调用是脱敏版，与轮内的 AIMessage 不同（已知的一次漂移）；结果仍一致。
    history = _history(call, frames)
    expected = _messages_to_dicts(runtime)
    replayed = _replayed(history, len(expected))
    assert _sha(replayed)[1] != _sha(expected)[1]
    assert _sha(replayed)[2] == _sha(expected)[2]
    # 下一轮起由落库版本接续：再下一轮的历史以上一轮回放为前缀。
    later = _messages_to_dicts(
        _build_messages([*history, HistoryItem(type="human", role="user", content=NEXT_USER_TEXT)], "再查")
    )
    assert _sha(later[: len(replayed)]) == _sha(replayed)


@pytest.mark.asyncio
async def test_plain_args_do_not_log_a_drift_note(caplog: pytest.LogCaptureFixture) -> None:
    call = {"id": "c-quiet", "name": PLUGIN_WORKER_TOOL_NAME, "args": PLAIN_ARGS}
    with caplog.at_level(logging.DEBUG, logger=plugin_redaction.__name__):
        await _run_turn(call, OUTPUT)
    assert not [record for record in caplog.records if record.name == plugin_redaction.__name__]


def test_legacy_email_redacted_records_replay_unchanged() -> None:
    legacy = json.dumps({"contacts": [{"email": EMAIL_REDACTED}]}, ensure_ascii=False)
    call = {"id": "c-old", "name": PLUGIN_WORKER_TOOL_NAME, "args": {}, "wire_args": json.dumps(PLAIN_ARGS)}
    history = [
        HistoryItem(type="human", role="user", content=USER_TEXT),
        HistoryItem(type="ai", role="assistant", content="", tool_calls=[call]),
        HistoryItem(type="tool", role="tool", content=legacy, tool_call_id=call["id"]),
    ]
    assert _replayed(history, 3)[2]["content"] == legacy


@pytest.mark.asyncio
async def test_oversized_result_replays_from_the_result_frame_without_the_reminder_frame() -> None:
    big = json.dumps({"email": EMAIL, "token": SECRET, "body": "x" * (MAX_SINGLE_TOOL_RESULT_CHARS * 2)})
    call = {"id": "c-big", "name": PLUGIN_WORKER_TOOL_NAME, "args": PLAIN_ARGS}
    runtime, _seen, frames, custom = await _run_turn(call, big)
    assert any(event["data"].get("model_content") for event in custom)  # reminder 帧本会补发；这里当它丢了
    result = next(frame for frame in frames if frame["type"] == SSE.TOOL_RESULT)
    assert SECRET not in result["model_content"] and EMAIL in result["model_content"]
    expected = _messages_to_dicts(runtime)
    assert _sha(_replayed(_history(call, frames), len(expected))) == _sha(expected)


@pytest.mark.parametrize("value", ["esc", "enter", "tab"])
def test_plain_key_field_is_kept_in_args_and_results(value: str) -> None:
    assert redact_tool_value({"key": value}) == {"key": value}
    assert redact_tool_value({"args": {"key": value}}) == {"args": {"key": value}}
    raw = json.dumps({"ok": True, "key": value})
    assert sanitize_tool_output(raw) == raw


@pytest.mark.parametrize("field", ["hotkey", "keys", "key_name", "monkey", "keyCode"])
def test_non_credential_key_like_fields_are_kept(field: str) -> None:
    assert redact_tool_value({field: "esc"}) == {field: "esc"}


@pytest.mark.parametrize(
    "field",
    [
        "api_key",
        "apiKey",
        "apikey",
        "api-key",
        "x_api_key",
        "x-api-key",
        "privateKey",
        "private_key",
        "secret_key",
        "access_key",
        "client_key",
        "signing_key",
        "encryption_key",
        "secret",
        "password",
        "token",
        "access_token",
        "accessToken",
        "authorization",
    ],
)
def test_credential_fields_are_still_redacted(field: str) -> None:
    assert redact_tool_value({"params": {field: "opaque-value"}}) == {"params": {field: REDACTED}}


def test_credential_shaped_values_are_redacted_even_under_a_plain_key_field() -> None:
    redacted = redact_tool_value({"key": SECRET, "args": {"key": f"Bearer {SECRET}"}})
    assert SECRET not in json.dumps(redacted)
    assert redacted["key"] == REDACTED
    assert redacted["args"]["key"] == f"Bearer {REDACTED}"


@pytest.mark.asyncio
async def test_key_press_args_persist_and_replay_unchanged(caplog: pytest.LogCaptureFixture) -> None:
    args = {"worker_id": "pc", "method": "pc.key", "params": {"key": "esc"}}
    call = {"id": "c-key", "name": PLUGIN_WORKER_TOOL_NAME, "args": args}
    output = json.dumps({"ok": True, "key": "esc"})
    with caplog.at_level(logging.DEBUG, logger=plugin_redaction.__name__):
        runtime, seen, frames, _custom = await _run_turn(call, output)
    assert seen[0]["params"] == {"key": "esc"}
    assert not [record for record in caplog.records if record.name == plugin_redaction.__name__]
    history = _history(call, frames)
    assert json.loads(history[1].tool_calls[0]["wire_args"])["params"] == {"key": "esc"}
    assert REDACTED not in history[2].content
    expected = _messages_to_dicts(runtime)
    assert _sha(_replayed(history, len(expected))) == _sha(expected)


@pytest.mark.asyncio
async def test_small_results_carry_no_model_content() -> None:
    call = {"id": "c-small", "name": PLUGIN_WORKER_TOOL_NAME, "args": PLAIN_ARGS}
    _runtime, _seen, frames, _custom = await _run_turn(call, OUTPUT)
    result = next(frame for frame in frames if frame["type"] == SSE.TOOL_RESULT)
    assert "model_content" not in result
