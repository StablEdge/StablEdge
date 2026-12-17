"""空参数守卫：执行层判定、第 2 次起提示升级、同一轮连续 3 次停止本轮。"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any, cast

import pytest

from app.agent.nodes.tool_node import _run_one
from app.agent.services.empty_args_guard import (
    MISSING_FIELDS_KEY,
    TOOL_ARGUMENTS_EMPTY_LOOP,
    EmptyToolArgsLoopError,
    empty_args_streaks,
    escalate_empty_args,
    incomplete_tool_args,
    raise_if_empty_args_loop,
)
from app.agent.services.repeat_failure_guard import TURN_TOOL_RESULTS_START_KEY
from app.agent.tool_errors import (
    EMPTY_ARGS_ESCALATE_FROM,
    EMPTY_ARGS_MAX_CONSECUTIVE,
    TOOL_ARGUMENTS_EMPTY,
    empty_arguments_message,
)
from app.llm.proxy.required_tool_args import ACTION_FIELD
from app.primitives.messages import ToolMessage
from app.primitives.tools import BaseTool, StructuredTool

STOP_WORDS = "不要再调用"
STOPPED_WORDS = "本轮已停止"


async def _lookup(path: str, mode: str = "plain") -> str:
    return f"{path}:{mode}"


async def _optional(mode: str = "plain") -> str:
    return mode


LOOKUP = StructuredTool.from_function(coroutine=_lookup, name="lookup", description="Lookup")
OPTIONAL = StructuredTool.from_function(coroutine=_optional, name="optional", description="Optional")
#: 只有 JSON schema 的判别联合工具（MCP / 插件工具即此形状）；执行层只读 ``tool_call_schema``。
UNION_TOOL = cast(
    BaseTool,
    SimpleNamespace(
        tool_call_schema={
            "type": "object",
            "properties": {},
            "discriminator": {"propertyName": ACTION_FIELD},
            "oneOf": [{"required": [ACTION_FIELD, "target"]}, {"required": [ACTION_FIELD]}],
        }
    ),
)


def _empty(name: str, call_id: str, missing: tuple[str, ...] = (ACTION_FIELD,)) -> dict[str, Any]:
    return {
        "tool_call_id": call_id,
        "tool_name": name,
        "tool_input": {},
        "output": empty_arguments_message(name, missing=missing),
        "success": False,
        "error_code": TOOL_ARGUMENTS_EMPTY,
        MISSING_FIELDS_KEY: list(missing),
    }


def _ok(name: str, call_id: str) -> dict[str, Any]:
    return {
        "tool_call_id": call_id,
        "tool_name": name,
        "tool_input": {"action": "read"},
        "output": "ok",
        "success": True,
    }


def _pair(result: dict[str, Any]) -> tuple[ToolMessage, dict[str, Any]]:
    return ToolMessage(content=result["output"], tool_call_id=result["tool_call_id"]), result


# ---- 判定 ----


def test_registered_tool_uses_the_shared_required_fields() -> None:
    assert incomplete_tool_args("terminal", {}, None) == (ACTION_FIELD,)
    assert incomplete_tool_args("terminal", {"command": "ls"}, None) == (ACTION_FIELD,)
    assert incomplete_tool_args("terminal", {"action": "read"}, None) == ()


def test_unregistered_tool_with_empty_args_uses_its_schema() -> None:
    assert incomplete_tool_args("lookup", {}, LOOKUP) == ("path",)


def test_partial_args_missing_an_ordinary_field_are_left_to_schema_validation() -> None:
    """给了参数只是少写普通字段：属普通参数错误（TOOL_ARGUMENTS_INVALID），由 schema 校验报出具体字段。"""
    assert incomplete_tool_args("lookup", {"mode": "x"}, LOOKUP) == ()
    assert incomplete_tool_args("lookup", {"path": "a"}, LOOKUP) == ()


def test_union_tool_schema_derives_only_the_discriminator() -> None:
    """各 action 分支自己的必填项（这里的 target）不在此列，仍由工具 schema 校验。"""
    assert incomplete_tool_args("plugin_tool", {}, UNION_TOOL) == (ACTION_FIELD,)
    assert incomplete_tool_args("plugin_tool", {"target": "x"}, UNION_TOOL) == (ACTION_FIELD,)
    assert incomplete_tool_args("plugin_tool", {ACTION_FIELD: "list"}, UNION_TOOL) == ()


def test_all_optional_or_unknown_tools_are_never_incomplete() -> None:
    assert incomplete_tool_args("optional", {}, OPTIONAL) == ()
    assert incomplete_tool_args("unknown", {}, None) == ()


@pytest.mark.asyncio
async def test_run_one_reports_empty_args_without_invoking_the_tool() -> None:
    call = {"id": "c1", "name": "lookup", "args": {}}
    _, result = await _run_one(call, {"lookup": LOOKUP}, asyncio.Semaphore(1), {})
    assert result["success"] is False
    assert result["error_code"] == TOOL_ARGUMENTS_EMPTY
    assert result[MISSING_FIELDS_KEY] == ["path"]
    assert "path" in result["output"]


# ---- 提示 ----


def test_message_escalates_by_attempt() -> None:
    first = empty_arguments_message("terminal", 1, (ACTION_FIELD,))
    second = empty_arguments_message("terminal", EMPTY_ARGS_ESCALATE_FROM, (ACTION_FIELD,))
    last = empty_arguments_message("terminal", EMPTY_ARGS_MAX_CONSECUTIVE, (ACTION_FIELD,))
    assert ACTION_FIELD in first and STOP_WORDS not in first
    assert f"{STOP_WORDS} terminal" in second
    assert STOPPED_WORDS in last
    assert empty_arguments_message("terminal") == empty_arguments_message("terminal", 1, ())


# ---- 连续计数与升级 ----


def test_streak_counts_per_tool_and_resets_on_success() -> None:
    results = [_empty("terminal", "a"), _ok("text_file", "b"), _empty("terminal", "c")]
    assert empty_args_streaks(results)["terminal"] == 2
    results.append(_ok("terminal", "d"))
    assert empty_args_streaks(results)["terminal"] == 0


def test_escalate_rewrites_message_and_result_alike() -> None:
    previous = [_empty("terminal", "a")]
    executed = [_pair(_empty("terminal", "b")), _pair(_ok("text_file", "c"))]
    rewritten = escalate_empty_args(executed, previous)
    message, result = rewritten[0]
    assert STOP_WORDS in message.content
    assert message.content == result["output"]
    assert message.tool_call_id == "b"
    assert rewritten[1] == executed[1]


def test_escalate_counts_within_one_batch() -> None:
    executed = [_pair(_empty("terminal", f"c{i}")) for i in range(EMPTY_ARGS_MAX_CONSECUTIVE)]
    rewritten = escalate_empty_args(executed, [])
    assert STOP_WORDS not in rewritten[0][0].content
    assert STOP_WORDS in rewritten[1][0].content
    assert STOPPED_WORDS in rewritten[-1][0].content


# ---- 止损 ----


def test_loop_stops_at_the_limit_with_code_and_readable_message() -> None:
    results = [_empty("terminal", f"c{i}") for i in range(EMPTY_ARGS_MAX_CONSECUTIVE)]
    with pytest.raises(EmptyToolArgsLoopError) as caught:
        raise_if_empty_args_loop({"tool_results": results})
    assert caught.value.code == TOOL_ARGUMENTS_EMPTY_LOOP
    assert caught.value.tool_name == "terminal"
    assert "terminal" in str(caught.value)
    assert str(EMPTY_ARGS_MAX_CONSECUTIVE) in str(caught.value)


def test_loop_not_stopped_below_the_limit_or_after_success() -> None:
    below = [_empty("terminal", f"c{i}") for i in range(EMPTY_ARGS_MAX_CONSECUTIVE - 1)]
    raise_if_empty_args_loop({"tool_results": below})
    raise_if_empty_args_loop({"tool_results": [*below, _ok("terminal", "x"), _empty("terminal", "y")]})


def test_other_tools_do_not_reset_the_streak() -> None:
    mixed: list[dict[str, Any]] = []
    for i in range(EMPTY_ARGS_MAX_CONSECUTIVE):
        mixed += [_empty("terminal", f"t{i}"), _ok("text_file", f"f{i}")]
    with pytest.raises(EmptyToolArgsLoopError):
        raise_if_empty_args_loop({"tool_results": mixed})


def test_only_this_turn_counts() -> None:
    earlier = [_empty("terminal", f"old{i}") for i in range(EMPTY_ARGS_MAX_CONSECUTIVE)]
    state = {"tool_results": [*earlier, _empty("terminal", "new")], TURN_TOOL_RESULTS_START_KEY: len(earlier)}
    raise_if_empty_args_loop(state)
