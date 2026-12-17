from __future__ import annotations

from unittest.mock import patch

import pytest
from pydantic import BaseModel, ValidationError

from app.agent.constants import tool_error_message
from app.agent.nodes import tool_node as tool_node_module
from app.agent.nodes.tool_execution import gate_tool_calls
from app.agent.nodes.tool_node import make_tool_node
from app.agent.services.repeat_failure_guard import (
    TURN_TOOL_RESULTS_START_KEY,
    reject_repeated_argument_failures,
    turn_tool_results,
)
from app.agent.tool_errors import (
    ARGUMENT_ERROR_PREFIX,
    TOOL_ARGUMENTS_INVALID,
    ToolArgumentError,
    describe_tool_error,
    is_argument_error,
)
from app.primitives.messages import AIMessage, ToolMessage
from app.primitives.tools import StructuredTool, tool
from app.tools.delegate_contracts import _build_subagent_initial_state
from app.tools.file_ops import _TEXT_FILE_REQUEST, text_file
from app.tools.text_file_args import MISSING_ACTION_MESSAGE, WRAPPED_ARGUMENTS_MESSAGE
from app.tools.tool_effects import EFFECT_NONE, file_effect_text


def _validation_error(payload: dict) -> Exception:
    try:
        _TEXT_FILE_REQUEST.validate_python(payload)
    except Exception as error:
        return error
    raise AssertionError("payload unexpectedly valid")


def test_validation_errors_become_one_actionable_line_without_echoing_input() -> None:
    secret_body = "x" * 50
    error = _validation_error({"action": "modify", "path": "a.txt", "old_text": secret_body})
    text = describe_tool_error(error)
    assert text.startswith(ARGUMENT_ERROR_PREFIX)
    assert "单处修改需要同时提供 old_text 和 new_text" in text
    assert secret_body not in text and "pydantic.dev" not in text and "Value error," not in text


@pytest.mark.parametrize(
    ("payload", "expected"),
    [
        ({"action": "create", "path": "a"}, "缺少参数 create.content"),
        ({"action": "read"}, "read 需要 path（单个文件）或 files（批量）二选一"),
        ({"action": "read", "path": "a", "bogus": 1}, "不支持参数 read.bogus"),
        ({"action": "rename", "path": "a"}, "action=rename 无效"),
        ({"path": "a"}, "缺少参数 action"),
    ],
)
def test_validation_error_kinds(payload: dict, expected: str) -> None:
    assert expected in describe_tool_error(_validation_error(payload))


class _Args(BaseModel):
    path: str


@tool(args_schema=_Args)
async def _strict(path: str) -> str:
    """测试用工具：入参按 schema 校验，执行时校验一份坏的 Host 响应。"""
    _Args.model_validate({"path": None})
    return path


@pytest.mark.asyncio
async def test_only_input_validation_counts_as_an_argument_error() -> None:
    with pytest.raises(ValidationError) as bad_input:
        await _strict.ainvoke({})
    assert is_argument_error(bad_input.value, _strict, {})
    with pytest.raises(ValidationError) as internal:
        await _strict.ainvoke({"path": "a"})
    assert not is_argument_error(internal.value, _strict, {"path": "a"})
    assert not is_argument_error(internal.value)


@pytest.mark.asyncio
async def test_text_file_schema_errors_are_raised_as_argument_errors() -> None:
    with pytest.raises(ToolArgumentError) as missing_path:
        await text_file.ainvoke({"action": "read"})
    assert is_argument_error(missing_path.value)
    expected = describe_tool_error(_validation_error({"action": "read"}))
    no_effect = f"{ARGUMENT_ERROR_PREFIX}{file_effect_text(EFFECT_NONE)} "
    assert describe_tool_error(missing_path.value) == expected.replace(ARGUMENT_ERROR_PREFIX, no_effect, 1)


def test_only_argument_errors_are_classified_and_others_keep_their_text() -> None:
    assert is_argument_error(ToolArgumentError("bad"))
    assert not is_argument_error(RuntimeError("503"))
    assert tool_error_message("terminal", RuntimeError("503 Service Unavailable")) == (
        "Error running terminal: 503 Service Unavailable"
    )


@pytest.mark.asyncio
async def test_text_file_explains_arguments_wrapped_in_input() -> None:
    with pytest.raises(ToolArgumentError) as wrapped:
        await text_file.ainvoke({"input": '{"action": "read", "path": "a.txt"}'})
    assert str(wrapped.value) == f"{file_effect_text(EFFECT_NONE)} {WRAPPED_ARGUMENTS_MESSAGE}"
    with pytest.raises(ToolArgumentError) as missing:
        await text_file.ainvoke({"path": "a.txt"})
    assert str(missing.value) == f"{file_effect_text(EFFECT_NONE)} {MISSING_ACTION_MESSAGE}"


@pytest.mark.asyncio
async def test_text_file_argument_errors_say_no_side_effect_and_stay_argument_errors() -> None:
    with pytest.raises(ToolArgumentError) as missing_path:
        await text_file.ainvoke({"action": "modify", "old_text": "a", "new_text": "b"})
    error = missing_path.value
    assert str(error).startswith("[副作用：无，文件未改动] ")
    assert is_argument_error(error)
    assert tool_error_message("text_file", error).startswith("Error running text_file: 参数无效：[副作用：无")


def _failure(call_id: str, args: dict, *, code: str = TOOL_ARGUMENTS_INVALID, output: str = "Error: first") -> dict:
    return {
        "tool_call_id": call_id,
        "tool_name": "text_file",
        "tool_input": args,
        "output": output,
        "success": False,
        "error_code": code,
    }


def _call(call_id: str, args: dict) -> dict:
    return {"id": call_id, "name": "text_file", "args": args}


def test_exact_repeat_of_an_argument_failure_is_not_executed() -> None:
    args = {"action": "modify", "path": "a.txt", "old_text": "x"}
    allowed, rejected = reject_repeated_argument_failures(
        [_call("c2", dict(reversed(list(args.items())))), _call("c3", {**args, "new_text": "y"})],
        [_failure("c1", args)],
    )
    assert [call["id"] for call in allowed] == ["c3"]
    message, result = rejected[0]
    assert isinstance(message, ToolMessage) and message.tool_call_id == "c2"
    assert "没有再执行" in message.content and "Error: first" in message.content
    assert result["success"] is False and result["error_code"] == TOOL_ARGUMENTS_INVALID


def test_non_argument_failures_and_later_repeats_keep_the_original_error() -> None:
    args = {"action": "read", "path": "a.txt"}
    allowed, rejected = reject_repeated_argument_failures(
        [_call("c2", args)], [_failure("c1", args, code="", output="Error: 503")]
    )
    assert allowed and not rejected

    _, first_repeat = reject_repeated_argument_failures([_call("c2", args)], [_failure("c1", args)])
    history = [_failure("c1", args), first_repeat[0][1]]
    _, second_repeat = reject_repeated_argument_failures([_call("c3", args)], history)
    assert second_repeat[0][0].content.count("没有再执行") == 1


def test_failures_from_an_earlier_task_of_a_reused_subagent_do_not_block() -> None:
    """可复用子代理续跑时带着上一轮的 tool_results：只比对本轮起点之后的。"""
    args = {"action": "read"}
    restored = {"tool_results": [_failure("old", args)], "messages": []}
    state = _build_subagent_initial_state(
        restored_state=restored,
        task="新任务",
        spec_skills=None,
        capability="operator",
        active_skills=[],
        max_iterations=5,
        model_config={},
        sub_model="m",
        sub_supports_vision=False,
        worker_id="w",
        instance_thread_id="t",
        instance_label="op",
        parent_thread_id="p",
        project_snapshot={},
        project_fingerprint="",
    )
    assert state[TURN_TOOL_RESULTS_START_KEY] == 1
    assert turn_tool_results(state) == []
    allowed, rejected = gate_tool_calls([_call("c2", args)], previous_results=turn_tool_results(state))
    assert allowed and not rejected

    state["tool_results"] = [*state["tool_results"], _failure("c1", args)]
    assert [r["tool_call_id"] for r in turn_tool_results(state)] == ["c1"]
    assert turn_tool_results({"tool_results": [_failure("c1", args)]})[0]["tool_call_id"] == "c1"


@pytest.mark.asyncio
@pytest.mark.parametrize(("turn_start", "executed"), [(1, True), (0, False)])
async def test_tool_node_only_compares_results_after_the_turn_start(turn_start: int, executed: bool) -> None:
    """tool_node 经 turn_tool_results 守门：起点之前（上一轮任务）的同参失败不拦本轮调用。"""
    args = {"action": "read"}
    invoked: list[dict] = []

    async def _run(action: str) -> str:
        invoked.append({"action": action})
        return "ok"

    fake = StructuredTool.from_function(coroutine=_run, name="text_file", description="fake")
    state = {
        "messages": [AIMessage(content="", tool_calls=[_call("c2", args)])],
        "tool_results": [_failure("old", args)],
        TURN_TOOL_RESULTS_START_KEY: turn_start,
        "chat_mode": "agent",
        "active_skills": [],
        "safety_confirmation_override": False,
    }

    async def _ignore(*_args, **_kwargs) -> None:
        return None

    with patch.object(tool_node_module, "dispatch", _ignore):
        await make_tool_node([fake])(state, {"metadata": {"thread_id": "t1"}})  # type: ignore[arg-type]
    assert bool(invoked) is executed


def test_gate_applies_the_repeat_guard_to_this_turns_results() -> None:
    args = {"action": "read"}
    allowed, rejected = gate_tool_calls([_call("c2", args)], previous_results=[_failure("c1", args)])
    assert not allowed and rejected[0][1]["tool_call_id"] == "c2"
