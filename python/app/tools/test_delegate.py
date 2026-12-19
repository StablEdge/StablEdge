"""P10-4 unit tests for the `subagent` delegation tool.

Locks the **current** behaviour of `_SubagentInput` and `create_subagent_tool`'s
return shape. Per the P10 修订方案 we deliberately do NOT add expectations
that empty strings should be rejected — that would require modifying the
production schema. If we want stricter input validation, that's a separate
slice with explicit production changes.
"""

from __future__ import annotations

import asyncio
import hashlib
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from pydantic import ValidationError

from app.agent.graph import _make_fork_runner
from app.agent.services.mode_policy import PIPELINE_SUBAGENT, READONLY_TOOLS
from app.agent.subagents import (
    SUBAGENT_RESEARCHER,
    SubAgentRegistry,
    SubAgentSpec,
    create_default_registry,
)
from app.llm.proxy.context import (
    REQUEST_PURPOSE_FORK_SKILL,
    REQUEST_PURPOSE_SUBAGENT,
    current_cache_epoch,
    current_cache_metadata_capability,
    current_context_meta,
    current_conversation_id,
    current_quota_request_id,
    current_request_purpose,
)
from app.primitives.messages import AIMessage
from app.primitives.tools import BaseTool, StructuredTool
from app.runtime.context import current_project_instructions
from app.tools.delegate import (
    SUBAGENT_THREAD_PREFIX,
    _SubagentInput,
    create_subagent_tool,
)
from app.tools.delegate_constants import (
    SUBAGENT_MAX_PARALLEL_CALLS,
    SUBAGENT_TITLE_MAX_CHARS,
    SUBAGENT_TOOL_NAME,
)
from app.agent.nodes.background_inbox import format_background_results
from app.tools.delegate_background import KIND_QUESTION
from app.tools.delegate_contracts import subagent_display_title, subagent_followup_title
from app.tools.report_tool import REPORT_RESULT_TOOL_NAME, REPORT_SECTION_CONCLUSION


class SubagentInputSchemaTests(unittest.TestCase):
    def test_accepts_well_formed_payload(self) -> None:
        payload = _SubagentInput(name="general-purpose", task="research foo")
        self.assertEqual(payload.name, "general-purpose")
        self.assertEqual(payload.task, "research foo")

    def test_rejects_empty_run_task_but_allows_list_without_task(self) -> None:
        with self.assertRaises(ValidationError):
            _SubagentInput(name="", task="")
        payload = _SubagentInput(action="list")
        self.assertEqual(payload.action, "list")
        self.assertEqual(payload.task, "")

    def test_default_run_requires_task(self) -> None:
        with self.assertRaises(ValidationError):
            _SubagentInput()
        with self.assertRaises(ValidationError):
            _SubagentInput(name="only-name")

    def test_extra_fields_are_ignored_by_default(self) -> None:
        # Default pydantic v2 behaviour for BaseModel without `extra="forbid"`:
        # unknown fields are silently dropped. Locking that contract.
        payload = _SubagentInput(name="x", task="y", extra="zzz")  # type: ignore[call-arg]
        self.assertEqual(payload.name, "x")
        self.assertEqual(payload.task, "y")
        self.assertFalse(hasattr(payload, "extra"))

    def test_field_descriptions_are_present(self) -> None:
        # The descriptions are surfaced verbatim to the LLM via the OpenAI tool
        # schema; pin them so they cannot drift silently.
        schema = _SubagentInput.model_json_schema()
        self.assertIn("Subagent type", schema["properties"]["name"]["description"])
        self.assertIn("Whether to carry memory", schema["properties"]["inherit_context"]["description"])
        self.assertIn("user's language", schema["properties"]["task"]["description"])


class CreateSubagentToolTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = MagicMock(name="engine")
        self.skill_registry = MagicMock(name="skill_registry")
        self.registry = SubAgentRegistry()
        self.registry.register(
            SubAgentSpec(
                name="general-purpose",
                description="通用子代理示例",
                model="test-model",
            )
        )

    def test_returns_a_structured_tool_named_subagent(self) -> None:
        tool = create_subagent_tool(self.engine, self.registry, [], self.skill_registry)
        self.assertIsInstance(tool, BaseTool)
        self.assertIsInstance(tool, StructuredTool)
        self.assertEqual(tool.name, SUBAGENT_TOOL_NAME)

    def test_tool_args_schema_is_subagent_input(self) -> None:
        tool = create_subagent_tool(self.engine, self.registry, [], self.skill_registry)
        self.assertIs(tool.args_schema, _SubagentInput)

    def test_description_includes_subagent_catalog(self) -> None:
        tool = create_subagent_tool(self.engine, self.registry, [], self.skill_registry)
        # Catalog line "- general-purpose: 通用子代理示例" must be embedded.
        self.assertIn("general-purpose", tool.description)
        self.assertIn("通用子代理示例", tool.description)

    def test_description_includes_usage_constraints(self) -> None:
        tool = create_subagent_tool(self.engine, self.registry, [], self.skill_registry)
        # Subagents are now recommended for large-context isolation while still
        # bounding misuse — pin both the recommended and discouraged sections
        # plus the parallelism limit.
        self.assertIn("[When to use subagents]", tool.description)
        self.assertIn("[Do not use subagents]", tool.description)
        self.assertIn("decides on its own whether to delegate", tool.description)
        self.assertIn(
            f"At most {SUBAGENT_MAX_PARALLEL_CALLS} subagent calls per turn",
            tool.description,
        )
        self.assertIn("all in parallel; only one direct writable subagent at a time", tool.description)
        # 分支工作流（方案 §2.4.2）：五个动作都要出现在描述里，held 槽位多时先让出。
        for action in ("branch_create", "branch_merge", "branch_delete", "branch_list", "integration_apply"):
            self.assertIn(action, tool.description)
        self.assertIn("free slots first by running branch_merge or branch_delete", tool.description)
        self.assertIn("[Memory: inherit_context]", tool.description)
        # 带记忆每轮都带着整段父对话直到压缩，跑得越久越贵：文案不得把它写成更省的默认选项。
        self.assertIn("keep false for almost all tasks", tool.description)
        self.assertIn("Must use false", tool.description)
        self.assertNotIn("更省", tool.description)
        self.assertNotIn("更省", _SubagentInput.model_json_schema()["properties"]["inherit_context"]["description"])
        self.assertNotIn("cheaper", tool.description)
        self.assertNotIn("cheaper", _SubagentInput.model_json_schema()["properties"]["inherit_context"]["description"])

    def test_empty_registry_still_produces_callable_tool(self) -> None:
        empty = SubAgentRegistry()
        tool = create_subagent_tool(self.engine, empty, [], self.skill_registry)
        self.assertEqual(tool.name, SUBAGENT_TOOL_NAME)
        self.assertIn("Available subagents", tool.description)

    def test_tool_is_async_via_coroutine(self) -> None:
        tool = create_subagent_tool(self.engine, self.registry, [], self.skill_registry)
        # StructuredTool stores its async function under `coroutine`.
        self.assertTrue(callable(tool.coroutine))


class DelegateWorkerPayloadTests(unittest.IsolatedAsyncioTestCase):
    async def test_spawned_and_done_events_carry_actual_model_key(self) -> None:
        registry = SubAgentRegistry()
        registry.register(SubAgentSpec(name="general-purpose", description="通用子代理示例"))
        dispatch = AsyncMock()
        final_state = {"messages": [AIMessage(content="完成")], "iteration": 2}

        with (
            patch("app.agent.graph.build_agent_graph", return_value=MagicMock()),
            patch(
                "app.tools.delegate_run.consume_subagent_events",
                new=AsyncMock(return_value=final_state),
            ),
            patch("app.tools.delegate_run.dispatch", new=dispatch),
            patch("app.tools.delegate_run.record_subagent_run"),
        ):
            tool = create_subagent_tool(MagicMock(), registry, [], MagicMock())
            result = await tool.ainvoke(
                {"name": "general-purpose", "task": "调研模型链路"},
                config={
                    "metadata": {
                        "model_config": {
                            "agent": "openai/main",
                            "subagent": "anthropic/actual-subagent",
                        },
                        "tool_call_id": "worker-1",
                    }
                },
            )

        self.assertEqual(result, "完成")
        payloads = {
            call.args[0]: call.args[1]
            for call in dispatch.await_args_list
            if call.args[0] in {"worker_spawned", "worker_done"}
        }
        self.assertEqual(
            payloads["worker_spawned"]["model_key"],
            "anthropic/actual-subagent",
        )
        self.assertEqual(
            payloads["worker_done"]["model_key"],
            "anthropic/actual-subagent",
        )

    async def test_short_title_names_the_worker_card_but_task_stays_complete(self) -> None:
        registry = SubAgentRegistry()
        registry.register(SubAgentSpec(name="general-purpose", description="通用子代理示例"))
        dispatch = AsyncMock()
        long_task = "背景：仓库是 Tauri2 + React19 的桌面应用。" * 10 + "目标：调研模型链路"

        with (
            patch("app.agent.graph.build_agent_graph", return_value=MagicMock()),
            patch(
                "app.tools.delegate_run.consume_subagent_events",
                new=AsyncMock(return_value={"messages": [AIMessage(content="完成")]}),
            ),
            patch("app.tools.delegate_run.dispatch", new=dispatch),
            patch("app.tools.delegate_run.record_subagent_run"),
        ):
            tool = create_subagent_tool(MagicMock(), registry, [], MagicMock())
            await tool.ainvoke(
                {"name": "general-purpose", "title": "  调研模型链路  ", "task": long_task},
                config={
                    "metadata": {
                        "model_config": {"agent": "openai/main"},
                        "tool_call_id": "worker-title",
                    }
                },
            )

        payloads = {
            call.args[0]: call.args[1]
            for call in dispatch.await_args_list
            if call.args[0] in {"worker_spawned", "worker_done"}
        }
        self.assertEqual(payloads["worker_spawned"]["title"], "调研模型链路")
        self.assertEqual(payloads["worker_spawned"]["task"], long_task)
        self.assertEqual(payloads["worker_done"]["title"], "调研模型链路")


class SubagentDisplayTitleTests(unittest.TestCase):
    def test_falls_back_to_task_head_when_title_missing(self) -> None:
        task = "x" * (SUBAGENT_TITLE_MAX_CHARS + 20)
        self.assertEqual(subagent_display_title("", task), "x" * SUBAGENT_TITLE_MAX_CHARS)
        self.assertEqual(subagent_display_title("   ", " 任务 "), "任务")

    def test_long_title_is_clamped(self) -> None:
        title = "标" * (SUBAGENT_TITLE_MAX_CHARS + 5)
        self.assertEqual(len(subagent_display_title(title, "task")), SUBAGENT_TITLE_MAX_CHARS)

    def test_whitespace_collapses_to_single_line(self) -> None:
        self.assertEqual(subagent_display_title("", "第一行\n\n第二行\t`code`"), "第一行 第二行 `code`")
        self.assertEqual(subagent_display_title(" 短\n标题 ", "task"), "短 标题")
        clamped = subagent_display_title("", "a\n" * SUBAGENT_TITLE_MAX_CHARS)
        self.assertNotIn("\n", clamped)
        self.assertLessEqual(len(clamped), SUBAGENT_TITLE_MAX_CHARS)

    def test_followup_keeps_original_title_without_stacking_suffix(self) -> None:
        first = subagent_followup_title("调研模型链路", "再查一下\n`B` 的情况")
        self.assertEqual(first, "调研模型链路 · 追问")
        self.assertEqual(subagent_followup_title(first, "又一次"), first)
        self.assertEqual(subagent_followup_title("", "再查一下\nB"), "再查一下 B")
        long = subagent_followup_title("标" * SUBAGENT_TITLE_MAX_CHARS, "x")
        self.assertEqual(len(long), SUBAGENT_TITLE_MAX_CHARS)
        self.assertTrue(long.endswith(" · 追问"))
        self.assertEqual(subagent_followup_title(long, "x"), long)


class BackgroundInboxHeadingTests(unittest.TestCase):
    def test_heading_title_stays_on_one_line(self) -> None:
        item = {"name": "researcher", "title": "第一行\n\n`第二行`", "status": "done", "worker_id": "w1"}
        text = format_background_results([item, {**item, "kind": KIND_QUESTION, "answer": "问？"}])
        self.assertIn('### researcher "第一行 `第二行`" · done · took 0:00\nworker_id: w1', text)
        self.assertIn('### researcher "第一行 `第二行`" asks\nworker_id: w1', text)


class DelegateContextIsolationTests(unittest.IsolatedAsyncioTestCase):
    def _tool(self):
        registry = SubAgentRegistry()
        registry.register(SubAgentSpec(name="general-purpose", description="通用子代理示例", model="test-model"))
        return create_subagent_tool(MagicMock(), registry, [], MagicMock())

    def _set_parent_context(self):
        return (
            current_conversation_id.set("parent-thread"),
            current_quota_request_id.set("quota-parent"),
            current_cache_epoch.set(7),
            current_context_meta.set({"parent": True}),
            current_cache_metadata_capability.set(True),
            current_request_purpose.set("parent-purpose"),
        )

    def _reset_parent_context(self, tokens) -> None:
        conversation, quota, epoch, meta, capability, purpose = tokens
        current_request_purpose.reset(purpose)
        current_cache_metadata_capability.reset(capability)
        current_context_meta.reset(meta)
        current_cache_epoch.reset(epoch)
        current_quota_request_id.reset(quota)
        current_conversation_id.reset(conversation)

    async def test_parallel_workers_get_independent_namespaces_and_parent_quota(self) -> None:
        observed: dict[str, dict] = {}

        async def consume(_graph, _state, config, *, worker_id, emit):
            await asyncio.sleep(0)
            observed[worker_id] = {
                "conversation_id": current_conversation_id.get(),
                "quota_request_id": current_quota_request_id.get(),
                "cache_epoch": current_cache_epoch.get(),
                "context_meta": current_context_meta.get(),
                "capability": current_cache_metadata_capability.get(),
                "purpose": current_request_purpose.get(),
                "thread_id": config["configurable"]["thread_id"],
            }
            return {"messages": [AIMessage(content=worker_id)], "iteration": 1}

        tokens = self._set_parent_context()
        try:
            with (
                patch("app.agent.graph.build_agent_graph", return_value=MagicMock()),
                patch("app.tools.delegate_run.consume_subagent_events", new=consume),
                patch("app.tools.delegate_run.dispatch", new=AsyncMock()),
                patch("app.tools.delegate_run.record_subagent_run"),
            ):
                tool = self._tool()
                first, second = await asyncio.gather(
                    tool.ainvoke(
                        {"name": "general-purpose", "task": "one"},
                        config={"metadata": {"tool_call_id": "worker-1"}},
                    ),
                    tool.ainvoke(
                        {"name": "general-purpose", "task": "two"},
                        config={"metadata": {"tool_call_id": "worker-2"}},
                    ),
                )

            self.assertEqual((first, second), ("worker-1", "worker-2"))
            model_namespace = hashlib.sha256(b"test-model").hexdigest()[:12]
            self.assertEqual(
                observed["worker-1"]["conversation_id"],
                f"parent-thread:subagent:worker-1:model:{model_namespace}",
            )
            self.assertEqual(
                observed["worker-2"]["conversation_id"],
                f"parent-thread:subagent:worker-2:model:{model_namespace}",
            )
            for worker_id, context in observed.items():
                self.assertEqual(context["quota_request_id"], "quota-parent")
                self.assertEqual(context["cache_epoch"], 7)
                self.assertEqual(context["context_meta"], {"parent": True})
                self.assertIs(context["capability"], True)
                self.assertEqual(context["purpose"], REQUEST_PURPOSE_SUBAGENT)
                self.assertEqual(
                    context["thread_id"],
                    f"{SUBAGENT_THREAD_PREFIX}parent-thread:subagent:{worker_id}:model:{model_namespace}",
                )
            self.assertEqual(current_conversation_id.get(), "parent-thread")
            self.assertEqual(current_quota_request_id.get(), "quota-parent")
            self.assertEqual(current_cache_epoch.get(), 7)
            self.assertEqual(current_context_meta.get(), {"parent": True})
            self.assertEqual(current_request_purpose.get(), "parent-purpose")
        finally:
            self._reset_parent_context(tokens)

    async def test_subagent_inherits_rules_and_isolates_namespace(self) -> None:
        observed: dict = {}

        async def consume(_graph, state, _config, *, worker_id, emit):
            observed["state"] = state
            observed["namespace"] = current_conversation_id.get()
            return {"messages": [AIMessage(content="done")], "iteration": 1}

        rules = current_project_instructions.set(
            {
                "content": "team rule",
                "fingerprint": "sha256:rules",
                "source_path": "AGENT.md",
                "source_kind": "workspace_root",
                "byte_count": 9,
            }
        )
        try:
            with (
                patch("app.agent.graph.build_agent_graph", return_value=MagicMock()),
                patch("app.tools.delegate_run.consume_subagent_events", new=consume),
                patch("app.tools.delegate_run.dispatch", new=AsyncMock()),
                patch("app.tools.delegate_run.record_subagent_run"),
            ):
                await self._tool().ainvoke(
                    {"name": "general-purpose", "task": "inspect"},
                    config={"metadata": {"tool_call_id": "worker-rules"}},
                )
        finally:
            current_project_instructions.reset(rules)

        self.assertEqual(observed["state"]["project_agent_instructions"], "team rule")
        self.assertEqual(
            observed["state"]["project_agent_instructions_fingerprint"],
            "sha256:rules",
        )
        self.assertIn(":rules:", observed["namespace"])

    async def test_failure_and_cancellation_restore_parent_context(self) -> None:
        async def fail(*_args, **_kwargs):
            raise RuntimeError("boom")

        async def cancel(*_args, **_kwargs):
            raise asyncio.CancelledError

        tokens = self._set_parent_context()
        try:
            for side_effect, expected_error in (
                (fail, None),
                (cancel, asyncio.CancelledError),
            ):
                with (
                    patch("app.agent.graph.build_agent_graph", return_value=MagicMock()),
                    patch("app.tools.delegate_run.consume_subagent_events", new=side_effect),
                    patch("app.tools.delegate_run.dispatch", new=AsyncMock()),
                    patch("app.tools.delegate_run.record_subagent_run"),
                ):
                    call = self._tool().ainvoke(
                        {"name": "general-purpose", "task": "fail"},
                        config={"metadata": {"tool_call_id": "worker-fail"}},
                    )
                    if expected_error is None:
                        result = await call
                        self.assertIn("Subagent execution failed", result)
                    else:
                        with self.assertRaises(expected_error):
                            await call

                self.assertEqual(current_conversation_id.get(), "parent-thread")
                self.assertEqual(current_quota_request_id.get(), "quota-parent")
                self.assertEqual(current_cache_epoch.get(), 7)
                self.assertEqual(current_context_meta.get(), {"parent": True})
                self.assertIs(current_cache_metadata_capability.get(), True)
                self.assertEqual(current_request_purpose.get(), "parent-purpose")
        finally:
            self._reset_parent_context(tokens)


if __name__ == "__main__":
    unittest.main()
