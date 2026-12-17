"""上下文 Fork（F2）：冻结父请求、分叉上下文、与父对话一致的压缩、工具拦截、错峰与 delegate 接入。"""

from __future__ import annotations

import asyncio
import json
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from app.agent import context_fork as cf
from app.agent.nodes.agent_node_fork import prepare_forked_request, remember_main_request
from app.agent.subagents import SUBAGENT_OPERATOR, SUBAGENT_RESEARCHER, create_default_registry
from app.llm.proxy.context import (
    CacheAffinityBinding,
    current_cache_affinity,
    current_conversation_id,
)
from app.primitives.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from app.runtime.context import current_thread_id
from app.tools.delegate import create_subagent_tool
from app.tools.delegate_constants import SUBAGENT_CAPABILITY_OPERABLE as OPERABLE
from app.tools.delegate_constants import SUBAGENT_CAPABILITY_READONLY as READONLY


def _response(*call_ids: str) -> AIMessage:
    return AIMessage(
        content="",
        id="ai-1",
        tool_calls=[{"id": cid, "name": "subagent_tool", "args": {"name": "fork", "task": cid}} for cid in call_ids],
    )


_CATALOG = SystemMessage(content="<available_subagents/>", id="catalog")


def _frozen(*call_ids: str, thread_id: str = "main", **overrides) -> cf.FrozenParentRequest:
    history = [HumanMessage(content="背景", id="h-1"), AIMessage(content="读过 a.py", id="a-1")]
    fields = dict(
        thread_id=thread_id,
        model_id="openai/main",
        llm_with_tools=MagicMock(name="llm_with_tools"),
        enriched_tools=[],
        system_content="SYSTEM",
        history=history,
        wire_history=[history[0], _CATALOG, history[1]],
        catalog_message=_CATALOG,
        compact_trigger_ratio=0.85,
        snapshot_inputs=dict(
            system_content="SYSTEM",
            tools=[],
            model_key="openai/main",
            request_options={"thinking": "provider_default"},
        ),
        response=_response(*call_ids),
        conversation_id="conv-main",
        cache_epoch=3,
    )
    fields.update(overrides)
    return cf.FrozenParentRequest(**fields)


class FrozenRequestRegistryTests(unittest.TestCase):
    def test_lookup_requires_the_tool_call_to_belong_to_the_latest_response(self) -> None:
        cf.remember_parent_request(_frozen("call-a", "call-b", thread_id="t-lookup"))
        self.assertIsNotNone(cf.parent_request_for("t-lookup", "call-b"))
        self.assertIsNone(cf.parent_request_for("t-lookup", "call-x"))
        self.assertIsNone(cf.parent_request_for("t-lookup", ""))
        self.assertIsNone(cf.parent_request_for("t-other", "call-a"))

    def test_responses_without_tool_calls_do_not_replace_the_frozen_request(self) -> None:
        cf.remember_parent_request(_frozen("call-a", thread_id="t-keep"))
        cf.remember_parent_request(_frozen(thread_id="t-keep"))
        self.assertIsNotNone(cf.parent_request_for("t-keep", "call-a"))

    def test_active_fork_resolves_from_runnable_metadata(self) -> None:
        frozen = _frozen("call-a")
        self.assertIsNone(cf.active_fork({"metadata": {}}))
        cf.activate("fork-1", frozen)
        try:
            self.assertIs(cf.active_fork({"metadata": {cf.CONTEXT_FORK_METADATA_KEY: "fork-1"}}), frozen)
        finally:
            cf.deactivate("fork-1")
        with self.assertRaises(RuntimeError):
            cf.active_fork({"metadata": {cf.CONTEXT_FORK_METADATA_KEY: "fork-1"}})


class ForkContextTests(unittest.TestCase):
    def test_sibling_forks_share_everything_up_to_the_directive(self) -> None:
        frozen = _frozen("call-a", "call-b")
        first = cf.fork_initial_messages(frozen, "看方案 A", READONLY)
        second = cf.fork_initial_messages(frozen, "看方案 B", READONLY)

        self.assertEqual(first[:2], frozen.history)
        self.assertIs(first[2], frozen.response)
        placeholders = first[3:5]
        self.assertTrue(all(isinstance(m, ToolMessage) for m in placeholders))
        self.assertEqual([m.tool_call_id for m in placeholders], ["call-a", "call-b"])
        self.assertTrue(all(m.content == cf.FORK_PLACEHOLDER_RESULT for m in placeholders))
        self.assertEqual([m.content for m in first[:-1]], [m.content for m in second[:-1]])
        self.assertIn("看方案 A", first[-1].content)
        self.assertIn("<context_fork>", first[-1].content)
        self.assertIn("read-only subtask", first[-1].content)

    def test_operator_directive_describes_the_operator_surface(self) -> None:
        directive = cf.fork_initial_messages(_frozen("call-a"), "按方案 B 改", OPERABLE)[-1].content
        self.assertIn("operator subtask", directive)
        self.assertIn("text_file", directive)
        self.assertIn("按方案 B 改", directive)

    def test_uncompacted_fork_reuses_the_parent_wire_prefix_byte_for_byte(self) -> None:
        frozen = _frozen("call-a")
        messages = cf.fork_initial_messages(frozen, "任务", READONLY)
        llm, tools, wire, llm_messages, system, snapshot = prepare_forked_request(frozen, messages)

        self.assertIs(llm, frozen.llm_with_tools)
        self.assertIs(tools, frozen.enriched_tools)
        self.assertEqual(system, "SYSTEM")
        self.assertEqual(wire, [*frozen.wire_history, *messages[len(frozen.history) :]])
        self.assertIsInstance(llm_messages[0], SystemMessage)
        self.assertEqual(llm_messages[1:], wire)
        self.assertEqual(snapshot.message_count, len(wire))

    def test_after_compaction_the_fork_rebuilds_its_wire_like_the_parent(self) -> None:
        frozen = _frozen("call-a")
        compacted = [
            HumanMessage(content="<summary>前文摘要</summary>", id="summary"),
            HumanMessage(content="<context_fork>任务</context_fork>", id="directive"),
            AIMessage(content="继续", id="a-9"),
        ]
        llm, _tools, wire, llm_messages, system, _snapshot = prepare_forked_request(frozen, compacted)

        self.assertFalse(frozen.prefix_intact(compacted))
        self.assertIs(llm, frozen.llm_with_tools)
        self.assertEqual(system, "SYSTEM")
        self.assertEqual(wire, [compacted[0], _CATALOG, compacted[1], compacted[2]])
        self.assertEqual(llm_messages[1:], wire)

    def test_compaction_threshold_follows_the_parent(self) -> None:
        from app.agent.nodes.agent_node_support import _autocompact_trigger_ratio

        frozen = _frozen("call-a", compact_trigger_ratio=0.75)
        cf.activate("fork-ratio", frozen)
        try:
            config = {
                "metadata": {
                    "subagent_worker_id": "w",
                    "subagent_capability": READONLY,
                    cf.CONTEXT_FORK_METADATA_KEY: "fork-ratio",
                }
            }
            self.assertEqual(_autocompact_trigger_ratio({}, config), 0.75)
        finally:
            cf.deactivate("fork-ratio")
        self.assertEqual(_autocompact_trigger_ratio({}, {"metadata": {"subagent_capability": READONLY}}), 0.85)

    def test_availability_errors(self) -> None:
        def code(result: str | None) -> str | None:
            return json.loads(result)["error"]["code"] if result else None

        self.assertEqual(code(cf.fork_unavailable_error(None)), cf.CONTEXT_FORK_UNAVAILABLE)
        forced = _frozen("call-a", forced_tool_choice=True)
        self.assertEqual(code(cf.fork_unavailable_error(forced)), cf.CONTEXT_FORK_UNAVAILABLE)
        self.assertIsNone(cf.fork_unavailable_error(_frozen("call-a")))


class ForkReadonlyGateTests(unittest.TestCase):
    def _call(self, tool_name: str, **args) -> dict:
        return {"id": f"id-{tool_name}-{args.get('action', '')}", "name": tool_name, "args": args}

    def test_same_readonly_surface_as_researcher(self) -> None:
        allowed_calls = [
            self._call("text_file", action="read", path="a.py"),
            self._call("web_search", query="x"),
            self._call("browser", action="click", ref="e1"),
            self._call("memory", action="search", query="x"),
            self._call("todo_write", todos=[]),
        ]
        denied_calls = [
            self._call("text_file", action="write", path="a.py"),
            self._call("terminal", action="read"),
            self._call("subagent_tool", name="researcher", task="x"),
            self._call("ask_user", question="?"),
            self._call("memory", action="write", content="x"),
        ]
        allowed, denied = cf.gate_context_fork_calls([*allowed_calls, *denied_calls], READONLY)

        self.assertEqual(allowed, allowed_calls)
        self.assertEqual([result["tool_call_id"] for _msg, result in denied], [c["id"] for c in denied_calls])
        message, result = denied[0]
        self.assertEqual(json.loads(message.content)["error"]["code"], cf.CONTEXT_FORK_DENIED)
        self.assertFalse(result["success"])

    def test_same_surface_as_operator(self) -> None:
        allowed_calls = [
            self._call("text_file", action="write", path="a.py"),
            self._call("text_file", action="read", path="a.py"),
            self._call("terminal", action="execute", command="npm test"),
            self._call("web_search", query="x"),
            self._call("todo_write", todos=[]),
        ]
        denied_calls = [
            self._call("terminal", action="read"),
            self._call("browser", action="click", ref="e1"),
            self._call("subagent_tool", name="operator", task="x"),
            self._call("skill", action="load"),
            self._call("memory", action="write", content="x"),
        ]
        allowed, denied = cf.gate_context_fork_calls([*allowed_calls, *denied_calls], OPERABLE)

        self.assertEqual(allowed, allowed_calls)
        self.assertEqual([result["tool_call_id"] for _msg, result in denied], [c["id"] for c in denied_calls])


class ForkLaunchOrderTests(unittest.IsolatedAsyncioTestCase):
    async def test_followers_wait_for_the_leaders_first_chunk(self) -> None:
        frozen = _frozen("call-a", "call-b", thread_id="t-order")
        leader = cf.ForkLaunchOrder(frozen, "call-a")
        follower = cf.ForkLaunchOrder(frozen, "call-b")
        self.assertTrue(leader.is_leader)
        self.assertFalse(follower.is_leader)

        await leader.wait_turn(timeout_s=0.01)
        waiting = asyncio.create_task(follower.wait_turn(timeout_s=5))
        await asyncio.sleep(0)
        self.assertFalse(waiting.done())
        leader.first_chunk_arrived()
        await asyncio.wait_for(waiting, timeout=1)
        leader.close()
        follower.close()

    async def test_follower_gives_up_after_timeout(self) -> None:
        frozen = _frozen("call-a", "call-b", thread_id="t-timeout")
        leader = cf.ForkLaunchOrder(frozen, "call-a")
        follower = cf.ForkLaunchOrder(frozen, "call-b")
        await asyncio.wait_for(follower.wait_turn(timeout_s=0.01), timeout=1)
        leader.close()


class RememberMainRequestTests(unittest.TestCase):
    def _prepared(self):
        return (
            MagicMock(),
            [],
            [HumanMessage(content="hi")],
            [SystemMessage(content="S"), HumanMessage(content="hi")],
            "S",
            None,
        )

    def test_requires_capture_from_prepare(self) -> None:
        remember_main_request(
            capture={},
            thread_id="t-nocapture",
            model_id="m",
            history=[],
            compact_trigger_ratio=0.85,
            prepared=self._prepared(),
            response=_response("call-a"),
            cache_epoch=1,
        )
        self.assertIsNone(cf.parent_request_for("t-nocapture", "call-a"))

    def test_inherited_cache_affinity_is_passed_down_on_epoch_one(self) -> None:
        conv = current_conversation_id.set("child-conv")
        aff = current_cache_affinity.set(CacheAffinityBinding("child-conv", "grandparent-conv", 4))
        try:
            remember_main_request(
                capture={"snapshot_inputs": {"system_content": "S", "tools": [], "model_key": "m"}},
                thread_id="t-aff",
                model_id="m",
                history=[],
                compact_trigger_ratio=0.85,
                prepared=self._prepared(),
                response=_response("call-a"),
                cache_epoch=1,
            )
        finally:
            current_cache_affinity.reset(aff)
            current_conversation_id.reset(conv)
        frozen = cf.parent_request_for("t-aff", "call-a")
        assert frozen is not None
        self.assertEqual((frozen.conversation_id, frozen.cache_epoch), ("grandparent-conv", 4))


class DelegateForkTests(unittest.IsolatedAsyncioTestCase):
    def _engine(self) -> MagicMock:
        engine = MagicMock()
        engine.get_model_profile = AsyncMock(return_value={"context_window": 100_000})
        return engine

    async def test_fork_without_frozen_request_is_rejected_before_spawning(self) -> None:
        tool = create_subagent_tool(self._engine(), create_default_registry([], []), [], MagicMock())
        token = current_thread_id.set("t-missing")
        try:
            result = await tool.ainvoke(
                {"name": SUBAGENT_RESEARCHER, "task": "核查", "wait": True, "inherit_context": True},
                config={"metadata": {"tool_call_id": "call-none"}},
            )
        finally:
            current_thread_id.reset(token)
        self.assertEqual(json.loads(result)["error"]["code"], cf.CONTEXT_FORK_UNAVAILABLE)

    async def test_fork_runs_on_parent_model_with_forked_context_and_affinity(self) -> None:
        frozen = _frozen("call-f", thread_id="t-delegate")
        cf.remember_parent_request(frozen)
        observed: dict = {}

        async def consume(_graph, state, config, *, worker_id, emit, before_start=None, on_first_model_output=None):
            observed["messages"] = state["messages"]
            observed["metadata"] = config["metadata"]
            observed["active"] = cf.active_fork(config)
            observed["conversation"] = current_conversation_id.get()
            observed["affinity"] = current_cache_affinity.get()
            observed["hooks"] = (before_start is not None, on_first_model_output is not None)
            return {"messages": [*state["messages"], AIMessage(content="结论：A 更好")], "iteration": 1}

        dispatch = AsyncMock()
        token = current_thread_id.set("t-delegate")
        conv = current_conversation_id.set("conv-main")
        try:
            with (
                patch("app.agent.graph.build_agent_graph", return_value=MagicMock()),
                patch("app.tools.delegate_run.consume_subagent_events", new=consume),
                patch("app.tools.delegate_run.dispatch", new=dispatch),
                patch("app.tools.delegate_run.record_subagent_run"),
            ):
                tool = create_subagent_tool(self._engine(), create_default_registry([], []), [], MagicMock())
                result = await tool.ainvoke(
                    {"name": SUBAGENT_RESEARCHER, "task": "比较方案 A", "wait": True, "inherit_context": True},
                    config={"metadata": {"tool_call_id": "call-f", "model_config": {"subagent": "other/model"}}},
                )
        finally:
            current_conversation_id.reset(conv)
            current_thread_id.reset(token)

        # 带记忆运行沿用主对话工具列表（没有 write_report），researcher 也按 inline 直接交结论。
        self.assertEqual(result, "结论：A 更好")
        self.assertIs(observed["messages"][len(frozen.history)], frozen.response)
        self.assertIn("比较方案 A", observed["messages"][-1].content)
        self.assertEqual(observed["metadata"][cf.CONTEXT_FORK_METADATA_KEY], "call-f")
        self.assertIs(observed["active"], frozen)
        self.assertIn(":ctxfork:call-f", observed["conversation"])
        self.assertEqual(
            observed["affinity"],
            CacheAffinityBinding(observed["conversation"], "conv-main", 3),
        )
        self.assertEqual(observed["hooks"], (True, True))
        self.assertIsNone(current_cache_affinity.get())
        spawned = next(c.args[1] for c in dispatch.await_args_list if c.args[0] == "worker_spawned")
        self.assertEqual(spawned["model_key"], "openai/main")
        self.assertTrue(spawned["context_fork"])
        with self.assertRaises(RuntimeError):
            cf.active_fork({"metadata": {cf.CONTEXT_FORK_METADATA_KEY: "call-f"}})

    async def test_operator_with_memory_borrows_the_instance_lock_but_keeps_its_memory(self) -> None:
        frozen = _frozen("call-op", thread_id="t-operator")
        cf.remember_parent_request(frozen)
        instance_state = {"messages": [{"type": "human", "data": {"content": "实例自己的旧记忆"}}]}
        store = MagicMock()
        store.acquire = AsyncMock(return_value={"revision": 2, "state": instance_state, "model_key": "slot/model"})
        store.commit = AsyncMock(return_value={"revision": 3, "status": "idle"})
        observed: dict = {}

        async def consume(_graph, state, config, *, worker_id, emit, before_start=None, on_first_model_output=None):
            observed["messages"] = state["messages"]
            observed["capability"] = config["metadata"]["subagent_capability"]
            observed["conversation"] = current_conversation_id.get()
            return {"messages": [*state["messages"], AIMessage(content="已按方案 B 修改 a.py")], "iteration": 3}

        token = current_thread_id.set("t-operator")
        try:
            with (
                patch("app.tools.delegate.SubagentStore", return_value=store),
                patch("app.agent.graph.build_agent_graph", return_value=MagicMock()),
                patch("app.tools.delegate_run.consume_subagent_events", new=consume),
                patch("app.tools.delegate_run.dispatch", new=AsyncMock()),
                patch("app.tools.delegate_run.record_subagent_run"),
            ):
                tool = create_subagent_tool(self._engine(), create_default_registry([], []), [], MagicMock())
                result = await tool.ainvoke(
                    {
                        "name": SUBAGENT_OPERATOR,
                        "instance_id": "park-dev",
                        "workspace": "direct",
                        "task": "按方案 B 改",
                        "wait": True,
                        "inherit_context": True,
                    },
                    config={"metadata": {"tool_call_id": "call-op"}},
                )
        finally:
            current_thread_id.reset(token)

        self.assertTrue(json.loads(result)["ok"])
        self.assertIs(observed["messages"][len(frozen.history)], frozen.response)
        self.assertIn("operator subtask", observed["messages"][-1].content)
        self.assertEqual(observed["capability"], OPERABLE)
        self.assertIn(":ctxfork:call-op:", observed["conversation"])
        self.assertEqual(store.acquire.await_args.kwargs["model_key"], "openai/main")
        commit = store.commit.await_args.kwargs
        self.assertEqual(commit["model_key"], "slot/model")
        self.assertEqual([m.content for m in commit["state"]["messages"]], ["实例自己的旧记忆"])


class ToolNodeForkGateTests(unittest.IsolatedAsyncioTestCase):
    async def test_fork_tool_node_denies_writes_without_executing_them(self) -> None:
        from app.agent.nodes import tool_node as tool_node_module
        from app.agent.nodes.tool_node import make_tool_node
        from app.agent.services.tool_permissions import permission_manager
        from app.config import config as app_config
        from app.primitives.tools import StructuredTool

        invoked: list[str] = []

        def _tool(name: str) -> StructuredTool:
            async def _run(**kwargs) -> str:  # noqa: ARG001
                invoked.append(name)
                return "ok"

            return StructuredTool.from_function(coroutine=_run, name=name, description="fake")

        async def _swallow(name, data, **_kwargs):  # noqa: ARG001
            return None

        state = {
            "messages": [
                AIMessage(
                    content="",
                    tool_calls=[
                        {"name": "web_search", "id": "c-read", "args": {"query": "x"}},
                        {"name": "file_create", "id": "c-write", "args": {"path": "a.txt", "content": "x"}},
                    ],
                )
            ],
            "tool_results": [],
            "skill_allowed_tools": [],
            "active_skills": [],
            "invoked_skills": {},
            "chat_mode": "agent",
        }
        permission_manager.reset_session()
        safety = app_config.agent_safety_confirmation_enabled
        app_config.agent_safety_confirmation_enabled = False
        try:
            node = make_tool_node([_tool("web_search"), _tool("file_create")])
            with patch.object(tool_node_module, "dispatch", _swallow):
                update = await node(
                    state,  # type: ignore[arg-type]
                    {
                        "metadata": {
                            "thread_id": "t1",
                            "subagent_capability": READONLY,
                            cf.CONTEXT_FORK_METADATA_KEY: "fork-x",
                        }
                    },
                )
        finally:
            app_config.agent_safety_confirmation_enabled = safety
            permission_manager.reset_session()

        self.assertEqual(invoked, ["web_search"])
        by_id = {m.tool_call_id: m for m in update["messages"] if isinstance(m, ToolMessage)}
        self.assertEqual(json.loads(by_id["c-write"].content)["error"]["code"], cf.CONTEXT_FORK_DENIED)


if __name__ == "__main__":
    unittest.main()
