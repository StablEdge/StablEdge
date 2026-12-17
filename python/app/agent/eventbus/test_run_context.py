"""``RunContext``：JSON 往返、过渡期 config 互转、ContextVar 作用域。"""

from __future__ import annotations

import pytest

from app.agent.eventbus.constants import SCHEMA_RUN_CONTEXT
from app.agent.eventbus.run_context import (
    EMPTY_RUN_CONTEXT,
    RunContext,
    current_run_context,
    use_run_context,
)


def test_json_round_trip() -> None:
    ctx = RunContext(
        thread_id="t-1",
        parent_thread_id="p-1",
        run_id="r-1",
        graph_id="subagent",
        worker_id="w-1",
        detached=True,
        recursion_limit=64,
        request={"chat_mode": "agent"},
    )
    payload = ctx.to_json()
    assert payload["schema"] == SCHEMA_RUN_CONTEXT
    assert RunContext.from_json(payload) == ctx


def test_from_config_reads_configurable_then_metadata() -> None:
    config = {
        "configurable": {"thread_id": "t-cfg"},
        "metadata": {"parent_thread_id": "p-1", "subagent_worker_id": "w-1", "harness": True},
        "recursion_limit": 128,
    }
    ctx = RunContext.from_config(config, graph_id="fork")
    assert (ctx.thread_id, ctx.parent_thread_id, ctx.worker_id) == ("t-cfg", "p-1", "w-1")
    assert (ctx.recursion_limit, ctx.graph_id) == (128, "fork")
    assert ctx.request["harness"] is True
    assert ctx.owner_thread_id() == "p-1"
    assert RunContext.from_config({"metadata": {"thread_id": "t-meta"}}).thread_id == "t-meta"
    assert RunContext.from_config(None) == EMPTY_RUN_CONTEXT


def test_to_config_has_no_callbacks() -> None:
    config = RunContext(thread_id="t-1", recursion_limit=8, request={"k": 1}).to_config({"langgraph_node": "agent"})
    assert config == {
        "metadata": {"k": 1, "langgraph_node": "agent", "thread_id": "t-1"},
        "configurable": {"thread_id": "t-1"},
        "recursion_limit": 8,
    }


def test_with_request_does_not_mutate_parent() -> None:
    parent = RunContext(request={"a": 1})
    child = parent.with_request({"b": 2})
    assert dict(parent.request) == {"a": 1}
    assert dict(child.request) == {"a": 1, "b": 2}


@pytest.mark.asyncio
async def test_use_run_context_restores() -> None:
    assert current_run_context() is EMPTY_RUN_CONTEXT
    with use_run_context(RunContext(thread_id="t-1")):
        assert current_run_context().thread_id == "t-1"
    assert current_run_context() is EMPTY_RUN_CONTEXT
