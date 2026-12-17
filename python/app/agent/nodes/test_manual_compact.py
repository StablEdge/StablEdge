"""用户主动压缩：不看触发线立即压缩，压完就结束，不调主模型。"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

import pytest
from pydantic import ValidationError

from app.agent.context.compact import (
    COMPACT_PAYLOAD_MESSAGES_BEFORE,
    CUSTOM_EVENT_COMPACT_STARTED,
    CompactResult,
)
from app.agent.graph import _should_continue
from app.agent.nodes.agent_node import make_agent_node
from app.agent.nodes.harness import route_entry
from app.api.agent.contracts import MessageRequest
from app.llm.proxy.context import current_cache_metadata_capability
from app.primitives.messages import AIMessage, HumanMessage, RemoveMessage, SystemMessage
from app.runtime.context import current_thread_id


class _Bound:
    def __init__(self, calls: list) -> None:
        self._calls = calls

    def bind(self, **_kwargs):
        return self

    async def ainvoke(self, _messages, config=None):
        self._calls.append("main")
        return AIMessage(content="should not happen")


class _LLM:
    def __init__(self, calls: list) -> None:
        self._calls = calls

    def bind_tools(self, _tools):
        return _Bound(self._calls)


class _Engine:
    def __init__(self, calls: list) -> None:
        self._calls = calls

    async def get_model(self, _model_id):
        return _LLM(self._calls)

    async def get_model_profile(self, _model_id):
        return {"context_window": 200_000}


class _PromptBuilder:
    _last_sent_delta: set[str] | None = None

    async def build(self, _state, _tools, model_key=None):  # noqa: ARG002
        return "system"


def _state(**extra) -> dict:
    return {
        "messages": [HumanMessage(content="hi"), AIMessage(content="hello")],
        "model_config": {"agent": "test-model"},
        "active_skills": [],
        "iteration": 0,
        "cache_epoch": 2,
        **extra,
    }


def _result() -> CompactResult:
    return CompactResult(
        summary_msg=HumanMessage(content="summary"),
        summary_text="summary",
        messages_compacted=2,
        tokens_before=100,
        tokens_after=10,
    )


class ManualCompactNodeTests(unittest.IsolatedAsyncioTestCase):
    async def _run(self, state: dict) -> tuple[list, AsyncMock, AsyncMock, dict]:
        calls: list = []
        node = make_agent_node(
            engine=_Engine(calls),
            tools=[],
            prompt_builder=_PromptBuilder(),
            skill_registry=None,
        )
        proxy = AsyncMock()
        proxy.commit_cache_boundary.side_effect = lambda **kwargs: {
            "persisted": True,
            "cache_epoch": kwargs["final_epoch"],
        }
        compact = AsyncMock(return_value=_result())
        usage = AsyncMock()
        self.emitted = AsyncMock()
        capability = current_cache_metadata_capability.set(True)
        thread = current_thread_id.set("thread-manual-compact")
        try:
            with (
                patch("app.security_proxy.RustSecurityProxy", return_value=proxy),
                patch("app.agent.nodes.agent_node_support.compact_conversation", compact),
                patch("app.agent.nodes.manual_compact.emit_usage_update", usage),
                patch("app.agent.nodes.agent_node_support._emit_compact_event", self.emitted),
            ):
                update = await node(state)
        finally:
            current_thread_id.reset(thread)
            current_cache_metadata_capability.reset(capability)
        return calls, compact, usage, update

    async def test_manual_compact_compacts_below_threshold_and_skips_main_model(self) -> None:
        calls, compact, usage, update = await self._run(_state(manual_compact=True))

        compact.assert_awaited_once()
        self.assertEqual(calls, [])
        self.assertIsInstance(update["messages"][0], RemoveMessage)
        self.assertEqual([m.content for m in update["messages"][1:]], ["summary"])
        self.assertEqual(update["last_api_usage"], {})
        self.assertGreater(update["cache_epoch"], 2)
        usage.assert_awaited_once()
        self.assertTrue(usage.await_args.kwargs["compacted"])
        self.assertEqual(usage.await_args.kwargs["role"], "agent")

    async def test_compact_started_carries_message_count(self) -> None:
        await self._run(_state(manual_compact=True))

        started = [c.args[1] for c in self.emitted.await_args_list if c.args[0] == CUSTOM_EVENT_COMPACT_STARTED]
        self.assertEqual(len(started), 1)
        self.assertEqual(started[0][COMPACT_PAYLOAD_MESSAGES_BEFORE], 2)

    async def test_normal_turn_below_threshold_does_not_compact(self) -> None:
        calls, compact, usage, _update = await self._run(_state())

        compact.assert_not_awaited()
        usage.assert_not_awaited()
        self.assertEqual(calls, ["main"])


def test_manual_compact_routes_straight_to_agent_and_ends() -> None:
    state = {"manual_compact": True, "harness": True, "messages": [AIMessage(content="", tool_calls=[])]}
    assert route_entry(state) == "agent"
    tool_tail = AIMessage(content="", tool_calls=[{"name": "x", "args": {}, "id": "c1"}])
    assert _should_continue({"manual_compact": True, "messages": [tool_tail]}) == "end"


def test_compact_only_is_exclusive_with_resume_and_system_origin() -> None:
    base = {"thread_id": "t", "content": "", "model_key": "test-model", "compact_only": True}
    assert MessageRequest(**base).compact_only is True
    for extra in (
        {"resume": True},
        {"harness_resume": True, "harness_plan_id": "p"},
        {"system_origin": "subagent_results"},
    ):
        with pytest.raises(ValidationError):
            MessageRequest(**base, **extra)
