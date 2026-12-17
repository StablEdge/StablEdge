"""GLM 兜底模型的流式工具调用回放：sidecar 解析层不丢参数，空参数 / 缺必需字段在 done 边界拦下。

2026-11-13 Internal 现场（thread-a667b648…）：opus 503 后切到 glm-5.3-flashx，第一次调用即
``text_file`` 参数恰为 2 字符 ``{}``（sidecar 日志 ``args_len=2 missing=['action']``），重试后变成
``terminal({})`` 并连续 285 次。调用 id 为 ``call_`` 前缀（OpenAI 形态）。

链路：GLM（OpenAI 流）→ model-hub zai 转换（Anthropic 事件，``arguments`` 非空才发
``input_json_delta``）→ DAB（LangChain tool_call_chunks）→ DAB SSE ``delta`` 帧 → 这里的
``_iter_event_chunks``。下面按 DAB SSE 帧回放 GLM 常见的三种分帧：

- 首帧带 id + name、``arguments`` 为空串，参数分片只带 ``index``（OpenAI 标准分帧）；
- 首帧之后整段参数一次给出（GLM 非增量输出）；
- 每片都重复 id + name（部分兼容实现的写法）。

前两组断言 sidecar 不丢、不改参数——若这些都通过而现场仍是 ``{}``，参数在 sidecar 之前就已经是
``{}``；后两组断言 ``{}`` 与缺 ``action`` 在 done 边界抛 ``IncompleteToolCallError``（带
``missing_fields``），走重试守卫而不是进工具层。
"""

from __future__ import annotations

import json
from functools import reduce
from operator import add
from typing import Any

import pytest

from app.llm.proxy import stream_events as stream_events_mod
from app.llm.proxy.required_tool_args import ACTION_FIELD, TOOL_REQUIRED_ARG_FIELDS, RequiredArgs, SchemaRequirements
from app.llm.proxy.stream import _schema_required
from app.llm.proxy.tool_call_guard import IncompleteToolCallError, is_missing_args_failure

GLM_CALL_ID = "call_b1fcb358c1b24a19aadba861"
EMPTY_OBJECT_ARGS = "{}"
TERMINAL_ARGS = {"action": "execute", "command": "git status", "action_name": "查看状态"}
TEXT_FILE_ARGS = {"action": "read", "path": "python/app/agent/llm_retry.py"}
FRAGMENT_SIZES = (1, 5, 32)
GLM_DONE_EVENT = {"type": "done", "stop_reason": "tool_use"}
SECOND_INDEX = 1
#: 没有兜底登记、只能从本次请求 ``tools`` 推出必需字段的工具（形状同真实线上的判别联合）。
UNREGISTERED_TOOL = "union_only_tool"
WIRE_PAYLOAD: dict[str, Any] = {
    "extra": {
        "tools": [
            {
                "type": "function",
                "function": {
                    "name": UNREGISTERED_TOOL,
                    "parameters": {
                        "type": "object",
                        "properties": {},
                        "discriminator": {"propertyName": ACTION_FIELD},
                        "oneOf": [{"type": "object", "required": [ACTION_FIELD]}],
                    },
                },
            }
        ]
    }
}


def _first_frame(tool: str, arguments: str, *, call_id: str = GLM_CALL_ID, index: int = 0) -> dict[str, Any]:
    function = {"name": tool, "arguments": arguments}
    return {"type": "delta", "tool_calls": [{"index": index, "id": call_id, "function": function}]}


def _args_frame(arguments: str, *, index: int = 0) -> dict[str, Any]:
    return {"type": "delta", "tool_calls": [{"index": index, "function": {"arguments": arguments}}]}


def _replay(
    events: list[dict[str, Any]], schema_required: SchemaRequirements | None = None
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """依次喂 DAB SSE 帧，返回聚合后的 tool_calls 与收尾附加字段。"""
    acc: dict[int, dict] = {}
    chunks: list[Any] = []
    for event in [*events, GLM_DONE_EVENT]:
        for chunk, _ in stream_events_mod._iter_event_chunks(event, acc, schema_required):
            if chunk is stream_events_mod._STREAM_DONE:
                break
            chunks.append(chunk)
    message = reduce(add, [chunk.message for chunk in chunks])
    return list(message.tool_calls), dict(message.additional_kwargs)


def _split(raw: str, size: int) -> list[str]:
    return [raw[start : start + size] for start in range(0, len(raw), size)]


def _openai_style(tool: str, args: dict[str, Any], size: int) -> list[dict[str, Any]]:
    raw = json.dumps(args, ensure_ascii=False)
    return [_first_frame(tool, ""), *[_args_frame(piece) for piece in _split(raw, size)]]


@pytest.mark.parametrize("size", FRAGMENT_SIZES)
@pytest.mark.parametrize(("tool", "args"), [("terminal", TERMINAL_ARGS), ("text_file", TEXT_FILE_ARGS)])
def test_openai_style_fragments_keep_every_argument(tool: str, args: dict[str, Any], size: int) -> None:
    calls, _ = _replay(_openai_style(tool, args, size))
    assert len(calls) == 1
    assert calls[0]["id"] == GLM_CALL_ID
    assert calls[0]["name"] == tool
    assert calls[0]["args"] == args


@pytest.mark.parametrize(("tool", "args"), [("terminal", TERMINAL_ARGS), ("text_file", TEXT_FILE_ARGS)])
def test_whole_arguments_after_empty_start_frame_are_kept(tool: str, args: dict[str, Any]) -> None:
    raw = json.dumps(args, ensure_ascii=False)
    calls, _ = _replay([_first_frame(tool, ""), _args_frame(raw)])
    assert calls[0]["args"] == args


def test_whole_arguments_in_first_frame_are_kept() -> None:
    calls, _ = _replay([_first_frame("terminal", json.dumps(TERMINAL_ARGS, ensure_ascii=False))])
    assert calls[0]["args"] == TERMINAL_ARGS


def test_id_and_name_repeated_on_every_fragment_do_not_duplicate() -> None:
    raw = json.dumps(TERMINAL_ARGS, ensure_ascii=False)
    events = [_first_frame("terminal", piece) for piece in _split(raw, FRAGMENT_SIZES[1])]
    calls, _ = _replay(events)
    assert len(calls) == 1
    assert calls[0]["name"] == "terminal"
    assert calls[0]["args"] == TERMINAL_ARGS


def test_two_glm_calls_in_one_reply_stay_apart() -> None:
    second_id = "call_second"
    terminal_raw = json.dumps(TERMINAL_ARGS, ensure_ascii=False)
    text_raw = json.dumps(TEXT_FILE_ARGS, ensure_ascii=False)
    events = [
        _first_frame("terminal", ""),
        _args_frame(terminal_raw),
        _first_frame("text_file", "", call_id=second_id, index=SECOND_INDEX),
        _args_frame(text_raw, index=SECOND_INDEX),
    ]
    calls, _ = _replay(events)
    expected = [("terminal", TERMINAL_ARGS), ("text_file", TEXT_FILE_ARGS)]
    assert [(call["name"], call["args"]) for call in calls] == expected


@pytest.mark.parametrize("tool", sorted(TOOL_REQUIRED_ARG_FIELDS))
def test_literal_empty_object_raises_for_every_registered_tool(tool: str) -> None:
    with pytest.raises(IncompleteToolCallError) as caught:
        _replay([_first_frame(tool, ""), _args_frame(EMPTY_OBJECT_ARGS)])
    assert caught.value.tool_name == tool
    assert caught.value.args_len == len(EMPTY_OBJECT_ARGS)
    assert caught.value.missing_fields == TOOL_REQUIRED_ARG_FIELDS[tool]
    assert is_missing_args_failure(caught.value)


@pytest.mark.parametrize("tool", ["terminal", "text_file"])
def test_start_frame_without_any_arguments_raises(tool: str) -> None:
    """zai 转换器遇到空 ``arguments`` 不发 input_json_delta：sidecar 只收到首帧，同样按缺字段拦下。"""
    with pytest.raises(IncompleteToolCallError) as caught:
        _replay([_first_frame(tool, "")])
    assert caught.value.missing_fields == (ACTION_FIELD,)
    assert caught.value.args_len == 0


def test_terminal_without_action_raises() -> None:
    raw = json.dumps({"command": "git status"})
    with pytest.raises(IncompleteToolCallError) as caught:
        _replay([_first_frame("terminal", ""), _args_frame(raw)])
    assert caught.value.missing_fields == (ACTION_FIELD,)
    assert caught.value.args_len == len(raw)


def test_wrapped_arguments_with_action_inside_are_left_to_the_tool_node() -> None:
    """``{"input": "<JSON>"}`` 由工具节点展开（wrapped_arguments），done 边界不能当成缺字段。"""
    wrapped = {"input": json.dumps(TERMINAL_ARGS, ensure_ascii=False)}
    calls, _ = _replay([_first_frame("terminal", json.dumps(wrapped, ensure_ascii=False))])
    assert calls[0]["args"] == wrapped


def test_optional_only_tool_may_stream_empty_object() -> None:
    calls, _ = _replay([_first_frame("browser_close", ""), _args_frame(EMPTY_OBJECT_ARGS)])
    assert calls[0]["args"] == {}


def test_payload_tools_derive_required_fields() -> None:
    expected = RequiredArgs(fields=(ACTION_FIELD,), key=(ACTION_FIELD,))
    assert _schema_required(WIRE_PAYLOAD) == {UNREGISTERED_TOOL: expected}
    assert _schema_required({}) == {}


def test_unregistered_tool_empty_object_raises_with_schema_from_the_request() -> None:
    """不靠手写登记：只要本次请求发出的 schema 有必需字段，``{}`` 就在 done 边界拦下。"""
    events = [_first_frame(UNREGISTERED_TOOL, ""), _args_frame(EMPTY_OBJECT_ARGS)]
    calls, _ = _replay(events)
    assert calls[0]["args"] == {}
    with pytest.raises(IncompleteToolCallError) as caught:
        _replay(events, _schema_required(WIRE_PAYLOAD))
    assert caught.value.missing_fields == (ACTION_FIELD,)
    assert caught.value.tool_name == UNREGISTERED_TOOL


def test_unregistered_tool_given_args_is_judged_by_its_key_field_only() -> None:
    required = _schema_required(WIRE_PAYLOAD)
    with pytest.raises(IncompleteToolCallError):
        _replay([_first_frame(UNREGISTERED_TOOL, json.dumps({"target": "x"}))], required)
    calls, _ = _replay([_first_frame(UNREGISTERED_TOOL, json.dumps({ACTION_FIELD: "list"}))], required)
    assert calls[0]["args"] == {ACTION_FIELD: "list"}
