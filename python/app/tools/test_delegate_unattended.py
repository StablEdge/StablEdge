"""无人值守轮次里的子代理：后台只在宿主承诺唤醒时开放，权限档原样传给子代理。"""

from __future__ import annotations

import asyncio
import json
import unittest
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

from app.agent.services.unattended_policy import (
    META_HOST_BACKGROUND_WAKE,
    META_UNATTENDED,
    META_UNATTENDED_ALLOWED_TOOLS,
    META_UNATTENDED_PROFILE,
    UNATTENDED_PROFILE_WORKSPACE_WRITE,
)
from app.agent.subagents import SubAgentRegistry, SubAgentSpec
from app.api.agent import cancel_state
from app.primitives.messages import AIMessage
from app.runtime.context import current_stream_id, current_thread_id
from app.tools import delegate_background as bg
from app.tools.delegate import create_subagent_tool
from app.tools.delegate_background_launch import background_allowed
from app.tools.delegate_constants import SUBAGENT_CAPABILITY_OPERABLE

THREAD = "channel-feishu-abc"
STREAM = "stream-remote"
MODEL_CONFIG = {"agent": "openai/main", "subagent": "anthropic/sub"}


def _unattended_meta(*, host_wake: bool, **extra: Any) -> dict[str, Any]:
    return {
        META_UNATTENDED: True,
        META_UNATTENDED_PROFILE: UNATTENDED_PROFILE_WORKSPACE_WRITE,
        META_UNATTENDED_ALLOWED_TOOLS: ["terminal"],
        META_HOST_BACKGROUND_WAKE: host_wake,
        "model_config": MODEL_CONFIG,
        **extra,
    }


class BackgroundAllowedTests(unittest.TestCase):
    def test_attended_session_runs_in_background(self) -> None:
        self.assertTrue(background_allowed({}, THREAD))

    def test_unattended_needs_a_host_that_wakes_it(self) -> None:
        self.assertFalse(background_allowed(_unattended_meta(host_wake=False), THREAD))
        self.assertTrue(background_allowed(_unattended_meta(host_wake=True), THREAD))

    def test_detached_parent_never_runs_in_background(self) -> None:
        self.assertFalse(background_allowed({}, "detached"))
        self.assertFalse(background_allowed(_unattended_meta(host_wake=True), ""))


class UnattendedDelegateTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        bg.reset_for_tests()
        self.registry = SubAgentRegistry()
        self.registry.register(SubAgentSpec(name="general-purpose", description="通用子代理"))
        self.registry.register(
            SubAgentSpec(
                name="operator",
                description="可操作子代理",
                capability=SUBAGENT_CAPABILITY_OPERABLE,
            )
        )
        cancel_state._stream_cancel_events[STREAM] = asyncio.Event()
        self.tokens = (current_thread_id.set(THREAD), current_stream_id.set(STREAM))

    def tearDown(self) -> None:
        current_stream_id.reset(self.tokens[1])
        current_thread_id.reset(self.tokens[0])
        cancel_state._stream_cancel_events.pop(STREAM, None)
        bg.reset_for_tests()

    async def _invoke(self, payload: dict[str, Any], meta: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        observed: dict[str, Any] = {}

        async def consume(_graph, state, _config, **kwargs):
            observed["state"] = state
            observed["background"] = "on_custom" in kwargs
            return {"messages": [AIMessage(content="结论")], "iteration": 1}

        store = MagicMock()
        store.acquire = AsyncMock(return_value={"revision": 0})
        store.commit = AsyncMock(return_value={"revision": 1, "status": "idle"})
        with (
            patch("app.agent.graph.build_agent_graph", return_value=MagicMock()),
            patch("app.tools.delegate.SubagentStore", return_value=store),
            patch("app.tools.delegate_run.consume_subagent_events", new=consume),
            patch("app.tools.delegate_run.dispatch", new=AsyncMock()),
            patch("app.tools.delegate_run.record_subagent_run"),
            patch("app.tools.delegate_run._discard_browser_scope", new=AsyncMock()),
            patch("app.tools.delegate._resolve_subagent_vision", new=AsyncMock(return_value=False)),
        ):
            tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
            result = await tool.ainvoke(payload, config={"metadata": {"tool_call_id": "worker-1", **meta}})
            job = bg._threads.get(THREAD, bg._ThreadJobs()).jobs.get("worker-1")
            if job is not None and job.task is not None:
                await job.task
        return result, observed

    def _assert_inherits_profile(self, state: dict[str, Any]) -> None:
        self.assertTrue(state["unattended"])
        self.assertEqual(state["unattended_profile"], UNATTENDED_PROFILE_WORKSPACE_WRITE)
        self.assertEqual(state["unattended_allowed_tools"], ["terminal"])
        self.assertFalse(state["host_background_wake"])

    async def test_channel_turn_runs_researcher_in_background_with_parent_profile(self) -> None:
        result, observed = await self._invoke(
            {"name": "general-purpose", "task": "调研"},
            _unattended_meta(host_wake=True),
        )

        self.assertEqual(json.loads(result)["status"], bg.STATUS_RUNNING)
        self.assertTrue(observed["background"])
        self._assert_inherits_profile(observed["state"])

    async def test_unattended_without_host_wake_stays_synchronous(self) -> None:
        result, observed = await self._invoke(
            {"name": "general-purpose", "task": "调研"},
            _unattended_meta(host_wake=False),
        )

        self.assertEqual(result, "结论")
        self.assertFalse(observed["background"])
        self._assert_inherits_profile(observed["state"])

    async def test_operator_runs_unattended_under_the_parent_profile(self) -> None:
        result, observed = await self._invoke(
            {"name": "operator", "task": "改文件", "instance_id": "ops", "wait": True, "workspace": "direct"},
            _unattended_meta(host_wake=True, chat_mode="agent"),
        )

        self.assertTrue(json.loads(result)["ok"])
        self._assert_inherits_profile(observed["state"])

    async def test_operator_is_still_refused_in_chat_mode(self) -> None:
        result, observed = await self._invoke(
            {"name": "operator", "task": "改文件", "instance_id": "ops", "wait": True},
            _unattended_meta(host_wake=True, chat_mode="chat"),
        )

        self.assertEqual(json.loads(result)["error"]["code"], "operator_agent_only")
        self.assertNotIn("state", observed)


if __name__ == "__main__":
    unittest.main()
