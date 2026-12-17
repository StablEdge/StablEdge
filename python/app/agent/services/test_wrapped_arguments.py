"""参数被包进 ``{"input": ...}`` 时的展开：哪些展开、哪些原样保留，以及回执两边一致。"""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import patch

import pytest
from pydantic import BaseModel

from app.agent.nodes import definition_reminder
from app.agent.nodes import tool_node as tool_node_module
from app.agent.nodes.tool_node import make_tool_node
from app.agent.services.wrapped_arguments import (
    ARGUMENTS_UNWRAPPED_KEY,
    ARGUMENTS_UNWRAPPED_NOTICE,
    unwrap_input_arguments,
    with_unwrapped_notice,
)
from app.primitives.messages import AIMessage, ToolMessage
from app.primitives.tools import StructuredTool
from app.tools.file_ops import text_file
from app.tools.shell_tool import terminal


def _reader() -> StructuredTool:
    async def _run(path: str) -> str:
        return f"读到 {path}"

    return StructuredTool.from_function(coroutine=_run, name="pdf_read", description="读文件")


class _EchoInput(BaseModel):
    input: str


def _echo() -> StructuredTool:
    """``input`` 是唯一参数的工具：只有一个 input 键本来就是合法调用。"""

    async def _run(input: str) -> str:  # noqa: A002
        return input

    return StructuredTool.from_function(coroutine=_run, name="echo", description="回显", args_schema=_EchoInput)


def _unwrap(name: str, args: dict, tool: Any) -> dict:
    return unwrap_input_arguments({"id": "c1", "name": name, "args": args}, {name: tool})


@pytest.mark.parametrize(
    "wrapped",
    [
        {"input": json.dumps({"action": "read", "path": "a.txt"})},
        {"input": {"action": "read", "path": "a.txt"}},
    ],
)
def test_json_string_or_object_in_input_is_flattened(wrapped: dict) -> None:
    call = _unwrap("text_file", wrapped, text_file)
    assert call["args"] == {"action": "read", "path": "a.txt"}
    assert call[ARGUMENTS_UNWRAPPED_KEY] is True
    assert call["id"] == "c1"


def test_terminal_write_keeps_its_own_input_and_wrapped_calls_still_unwrap() -> None:
    write = {"action": "write", "shell_id": "s1", "input": "ls\n", "action_name": "写入"}
    assert _unwrap("terminal", write, terminal)["args"] == write
    # 写进终端的文本恰好是 JSON 也不动：正常调用带 action 与 shell_id，不止 input 一个键。
    json_text = {**write, "input": json.dumps({"action": "execute"})}
    assert ARGUMENTS_UNWRAPPED_KEY not in _unwrap("terminal", json_text, terminal)

    wrapped = _unwrap("terminal", {"input": json.dumps(write)}, terminal)
    assert wrapped["args"] == write and wrapped[ARGUMENTS_UNWRAPPED_KEY] is True


def test_terminal_does_not_unwrap_when_the_inner_object_is_not_a_valid_call() -> None:
    call = _unwrap("terminal", {"input": json.dumps({"shell_id": "s1"})}, terminal)
    assert call["args"] == {"input": json.dumps({"shell_id": "s1"})}
    assert ARGUMENTS_UNWRAPPED_KEY not in call


def test_tool_whose_only_parameter_is_input_is_left_alone() -> None:
    args = {"input": json.dumps({"path": "a.txt"})}
    assert ARGUMENTS_UNWRAPPED_KEY not in _unwrap("echo", args, _echo())


@pytest.mark.parametrize(
    "args",
    [
        {"input": "不是 JSON"},
        {"input": "[1, 2]"},
        {"input": "{}"},
        {"input": json.dumps({"input": "x"})},
        {"input": json.dumps({"path": "a"}), "path": "b"},
        {"path": "a.txt"},
    ],
)
def test_other_shapes_are_left_alone(args: dict) -> None:
    call = _unwrap("pdf_read", args, _reader())
    assert call["args"] == args and ARGUMENTS_UNWRAPPED_KEY not in call


def test_unknown_tool_is_left_alone() -> None:
    call = unwrap_input_arguments({"name": "nope", "args": {"input": '{"a": 1}'}}, {})
    assert ARGUMENTS_UNWRAPPED_KEY not in call


def test_notice_is_added_only_for_unwrapped_runs() -> None:
    assert with_unwrapped_notice("x", {ARGUMENTS_UNWRAPPED_KEY: True}) == f"{ARGUMENTS_UNWRAPPED_NOTICE}\nx"
    assert with_unwrapped_notice("x", {ARGUMENTS_UNWRAPPED_KEY: False}) == "x"
    assert with_unwrapped_notice("x", None) == "x"


async def _run_node(calls: list[dict]) -> dict[str, Any]:
    async def capture(name, data, **_kwargs):  # noqa: ARG001
        return None

    node = make_tool_node([_reader()])
    state = {
        "messages": [AIMessage(content="", tool_calls=calls)],
        "tool_results": [],
        "chat_mode": "agent",
        "active_skills": [],
        "safety_confirmation_override": False,
    }
    with (
        patch.object(tool_node_module, "dispatch", capture),
        patch.object(definition_reminder, "dispatch", capture),
    ):
        return await node(state, {"metadata": {"thread_id": "t1"}})  # type: ignore[arg-type]


@pytest.mark.asyncio
async def test_tool_node_runs_the_flattened_arguments_and_says_so() -> None:
    update = await _run_node([{"id": "c1", "name": "pdf_read", "args": {"input": '{"path": "a.pdf"}'}}])
    message = next(m for m in update["messages"] if isinstance(m, ToolMessage))
    assert message.content == f"{ARGUMENTS_UNWRAPPED_NOTICE}\n读到 a.pdf"
    result = update["tool_results"][-1]
    assert result["success"] is True and result["tool_input"] == {"path": "a.pdf"}


@pytest.mark.asyncio
async def test_tool_node_leaves_flat_arguments_without_notice() -> None:
    update = await _run_node([{"id": "c1", "name": "pdf_read", "args": {"path": "a.pdf"}}])
    message = next(m for m in update["messages"] if isinstance(m, ToolMessage))
    assert message.content == "读到 a.pdf"
