from __future__ import annotations

import asyncio

import pytest
from pydantic import BaseModel

from app.agent.nodes.tool_node import _run_one
from app.agent.tool_errors import TOOL_ARGUMENTS_INVALID, ToolArgumentError
from app.primitives.tools import StructuredTool
from app.runtime.context import current_tool_call_id


@pytest.mark.asyncio
async def test_run_one_isolates_and_resets_tool_call_context() -> None:
    barrier = asyncio.Event()
    observed: dict[str, str | None] = {}

    async def inspect(label: str) -> str:
        if label == "a":
            await barrier.wait()
        else:
            observed[label] = current_tool_call_id.get()
            barrier.set()
        observed[label] = current_tool_call_id.get()
        return label

    tool = StructuredTool.from_function(
        coroutine=inspect,
        name="inspect_context",
        description="Inspect context",
    )
    tool_map = {tool.name: tool}
    semaphore = asyncio.Semaphore(2)

    await asyncio.gather(
        _run_one(
            {"id": "call-a", "name": tool.name, "args": {"label": "a"}},
            tool_map,
            semaphore,
            {},
        ),
        _run_one(
            {"id": "call-b", "name": tool.name, "args": {"label": "b"}},
            tool_map,
            semaphore,
            {},
        ),
    )

    assert observed == {"a": "call-a", "b": "call-b"}
    assert current_tool_call_id.get() is None


class _HostReply(BaseModel):
    ok: bool


async def _lookup(path: str, mode: str = "plain") -> str:
    if mode == "bad":
        raise ToolArgumentError("mode 只能是 plain")
    if mode == "host":
        # 工具内部校验 Host 回包失败：与入参无关，不记为参数错误。
        _HostReply.model_validate({"ok": "not-a-bool"})
    return path


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("args", "expected_code"),
    [
        ({"mode": "plain"}, TOOL_ARGUMENTS_INVALID),
        ({"path": "a", "mode": "bad"}, TOOL_ARGUMENTS_INVALID),
        ({"path": "a", "mode": "host"}, None),
        ({"path": "a"}, None),
    ],
    ids=["schema_rejects", "tool_argument_error", "internal_validation", "success"],
)
async def test_run_one_marks_only_argument_errors(args: dict, expected_code: str | None) -> None:
    tool = StructuredTool.from_function(coroutine=_lookup, name="lookup", description="Lookup")
    _, result = await _run_one({"id": "c1", "name": "lookup", "args": args}, {"lookup": tool}, asyncio.Semaphore(1), {})
    assert result.get("error_code") == expected_code
    assert result["success"] is (expected_code is None and args.get("mode") != "host")
