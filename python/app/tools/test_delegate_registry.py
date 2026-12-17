"""Fork isolation, report extraction, registry, and result-bound tests."""

from __future__ import annotations

import unittest
from unittest.mock import MagicMock, patch

from app.agent.graph import _make_fork_runner
from app.agent.services.mode_policy import PIPELINE_SUBAGENT, READONLY_TOOLS
from app.agent.subagent_runtime.constants import (
    DELIVER_DOCUMENT,
    DELIVER_INLINE,
    WRITE_REPORT_TOOL_NAME,
)
from app.agent.subagents import SUBAGENT_QUICK, SUBAGENT_RESEARCHER, create_default_registry
from app.llm.proxy.context import (
    REQUEST_PURPOSE_FORK_SKILL,
    current_cache_epoch,
    current_cache_metadata_capability,
    current_context_meta,
    current_conversation_id,
    current_quota_request_id,
    current_request_purpose,
)
from app.primitives.messages import AIMessage
from app.primitives.tools import BaseTool
from app.runtime.context import current_project_instructions
from app.tools.delegate import SUBAGENT_THREAD_PREFIX
from app.tools.delegate_constants import SUBAGENT_TOOL_NAME
from app.tools.delegate_result import (
    MAX_SUBAGENT_RESULT_CHARS,
    _bound_subagent_result,
    _extract_report_result,
)
from app.tools.report_tool import REPORT_RESULT_TOOL_NAME, REPORT_SECTION_CONCLUSION


class ForkContextIsolationTests(unittest.IsolatedAsyncioTestCase):
    async def test_fork_runner_reuses_child_context_isolation(self) -> None:
        observed: list[dict] = []

        async def fake_run_inline(_graph, _state, *, config):
            observed.append(
                {
                    "conversation_id": current_conversation_id.get(),
                    "quota_request_id": current_quota_request_id.get(),
                    "cache_epoch": current_cache_epoch.get(),
                    "context_meta": current_context_meta.get(),
                    "capability": current_cache_metadata_capability.get(),
                    "purpose": current_request_purpose.get(),
                    "thread_id": config["configurable"]["thread_id"],
                }
            )
            return {"messages": [AIMessage(content="fork done")]}

        conversation = current_conversation_id.set("parent-thread")
        quota = current_quota_request_id.set("quota-parent")
        epoch = current_cache_epoch.set(8)
        meta = current_context_meta.set({"parent": True})
        capability = current_cache_metadata_capability.set(True)
        purpose = current_request_purpose.set("parent-purpose")
        try:
            with (
                patch("app.agent.graph.build_agent_graph", return_value=object()),
                patch("app.agent.graph.run_inline", new=fake_run_inline),
            ):
                runner = _make_fork_runner(MagicMock(), [], None)
                first = await runner("inspect", "instructions")
                second = await runner("inspect", "instructions")
                third = await runner("inspect", "different instructions")

            self.assertEqual((first, second, third), ("fork done", "fork done", "fork done"))
            self.assertEqual(len(observed), 3)
            self.assertEqual(
                observed[0]["conversation_id"],
                observed[1]["conversation_id"],
            )
            self.assertNotEqual(
                observed[0]["conversation_id"],
                observed[2]["conversation_id"],
            )
            for context in observed:
                self.assertTrue(
                    context["conversation_id"].startswith(
                        "parent-thread:fork:inspect:",
                    )
                )
                self.assertEqual(
                    context["thread_id"],
                    f"fork-skill-{context['conversation_id']}",
                )
                self.assertEqual(context["quota_request_id"], "quota-parent")
                self.assertEqual(context["cache_epoch"], 8)
                self.assertEqual(context["context_meta"], {"parent": True})
                self.assertIs(context["capability"], True)
                self.assertEqual(context["purpose"], REQUEST_PURPOSE_FORK_SKILL)
            self.assertEqual(current_conversation_id.get(), "parent-thread")
            self.assertEqual(current_quota_request_id.get(), "quota-parent")
            self.assertEqual(current_request_purpose.get(), "parent-purpose")
        finally:
            current_request_purpose.reset(purpose)
            current_cache_metadata_capability.reset(capability)
            current_context_meta.reset(meta)
            current_cache_epoch.reset(epoch)
            current_quota_request_id.reset(quota)
            current_conversation_id.reset(conversation)

    async def test_fork_inherits_rules_and_isolates_namespace(self) -> None:
        observed: list[tuple[dict, str | None]] = []

        async def fake_run_inline(_graph, state, *, config):
            observed.append((state, current_conversation_id.get()))
            return {"messages": [AIMessage(content="done")]}

        instructions = current_project_instructions.set(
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
                patch("app.agent.graph.build_agent_graph", return_value=object()),
                patch("app.agent.graph.run_inline", new=fake_run_inline),
            ):
                await _make_fork_runner(MagicMock(), [], None)("inspect", "body")
        finally:
            current_project_instructions.reset(instructions)

        state, namespace = observed[0]
        self.assertEqual(state["project_agent_instructions"], "team rule")
        self.assertEqual(state["project_agent_instructions_fingerprint"], "sha256:rules")
        self.assertIn(":rules:", namespace or "")


def _report_call_message(args: dict) -> AIMessage:
    return AIMessage(
        content="",
        tool_calls=[{"name": REPORT_RESULT_TOOL_NAME, "args": args, "id": "call-1"}],
    )


class ExtractReportResultTests(unittest.TestCase):
    """delegate 结果提取三路径:有 report_result / 无(回落) / 截断由 bound 兜底。"""

    def test_extracts_last_report_result_args(self) -> None:
        messages = [
            _report_call_message({"conclusion": "初版结论"}),
            AIMessage(content="中间消息"),
            _report_call_message({"conclusion": "最终结论", "key_findings": ["要点"]}),
            AIMessage(content="收尾寒暄"),
        ]
        out = _extract_report_result(messages)
        self.assertIn(REPORT_SECTION_CONCLUSION, out)
        self.assertIn("最终结论", out)
        self.assertNotIn("初版结论", out)

    def test_no_report_call_returns_empty_for_fallback(self) -> None:
        messages = [AIMessage(content="子代理没守协议，直接输出了总结")]
        self.assertEqual(_extract_report_result(messages), "")

    def test_invalid_args_fall_back_to_empty(self) -> None:
        # 缺 conclusion 的非法入参不产出半成品汇报。
        self.assertEqual(_extract_report_result([_report_call_message({})]), "")

    def test_other_tool_calls_are_ignored(self) -> None:
        messages = [
            AIMessage(
                content="",
                tool_calls=[{"name": "read", "args": {"path": "a"}, "id": "c"}],
            )
        ]
        self.assertEqual(_extract_report_result(messages), "")


class DefaultRegistryTests(unittest.TestCase):
    def test_researcher_spec_shape(self) -> None:
        tools = [MagicMock(spec=BaseTool)]
        registry = create_default_registry(tools)
        spec = registry.get(SUBAGENT_RESEARCHER)
        self.assertIsNotNone(spec)
        self.assertEqual(spec.pipeline, PIPELINE_SUBAGENT)
        # researcher 文档交付：在调研工具后追加 write_report；quick 沿用原工具面、结论直接返回。
        self.assertEqual(spec.deliver, DELIVER_DOCUMENT)
        self.assertEqual(spec.tools[: len(tools)], tools)
        self.assertEqual([t.name for t in spec.tools[len(tools) :]], [WRITE_REPORT_TOOL_NAME])
        self.assertIn("report_result", spec.description)
        self.assertIn("web_search", spec.description)
        self.assertIn("fetch_page", spec.description)
        quick = registry.get(SUBAGENT_QUICK)
        self.assertIsNotNone(quick)
        self.assertEqual(quick.deliver, DELIVER_INLINE)
        self.assertIs(quick.tools, tools)

    def test_thread_prefix_constant(self) -> None:
        # 跨进程契约:前端隐藏子线程 threadId 前缀必须与之对齐。
        self.assertEqual(SUBAGENT_THREAD_PREFIX, "subagent-")


class ResearchToolSurfaceTests(unittest.TestCase):
    """deps._get_research_tools 的 allowlist:只读 + 统一浏览器 + report_result。"""

    def _named_tool(self, name: str) -> MagicMock:
        t = MagicMock(spec=BaseTool)
        t.name = name
        return t

    def test_allowlist_composition(self) -> None:
        from app.api.agent.deps import _get_research_tools

        base = [
            self._named_tool(n)
            for n in [
                "read",
                "grep",
                "fetch_page",
                "web_search",
                "file_create",
                "file_modify",
                "shell_execute",
                "pdf_read",
                "browser",
                "browser_open",
                "browser_click",
                "todo_write",
            ]
        ]
        result = _get_research_tools(base)
        names = {t.name for t in result}
        # 只读派生自 READONLY_TOOLS 单一来源（含公网调研）。
        self.assertIn("read", names)
        self.assertIn("grep", names)
        self.assertIn("pdf_read", names)
        self.assertIn("fetch_page", names)
        self.assertIn("web_search", names)
        self.assertTrue(names & READONLY_TOOLS)
        # 统一浏览器工具完整保留；旧的拆分工具表面不得恢复。
        self.assertIn("browser", names)
        self.assertNotIn("browser_open", names)
        self.assertNotIn("browser_click", names)
        # 唯一写工具是 report_result；todo_write 只写子任务卡片自己的清单。
        self.assertIn(REPORT_RESULT_TOOL_NAME, names)
        self.assertIn("todo_write", names)
        # 写/执行/派生类一律排除。
        for banned in [
            "file_create",
            "file_modify",
            "shell_execute",
            SUBAGENT_TOOL_NAME,
            "skill",
        ]:
            self.assertNotIn(banned, names)


class BoundSubagentResultTests(unittest.TestCase):
    def test_short_result_is_returned_verbatim(self) -> None:
        text = "结论：已修复登录 bug。"
        self.assertEqual(_bound_subagent_result(text), text)

    def test_oversized_result_is_clamped(self) -> None:
        text = "x" * (MAX_SUBAGENT_RESULT_CHARS * 2)
        out = _bound_subagent_result(text)
        self.assertLess(len(out), len(text))
        self.assertIn("已截断", out)

    def test_clamped_result_keeps_head_and_tail(self) -> None:
        text = "HEAD" + ("y" * (MAX_SUBAGENT_RESULT_CHARS * 2)) + "TAIL"
        out = _bound_subagent_result(text)
        self.assertTrue(out.startswith("HEAD"))
        self.assertTrue(out.endswith("TAIL"))
