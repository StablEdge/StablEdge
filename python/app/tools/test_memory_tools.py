"""Tests for long-term memory tools and constants."""

from __future__ import annotations

import json
import unittest
from unittest.mock import AsyncMock, patch

from pydantic import ValidationError

from app.agent.services.memory_approval import (
    MEMORY_APPROVAL_METADATA_KEY,
    build_memory_attestation,
)
from app.runtime.context import current_thread_id
from app.tools.memory_constants import (
    MEMORY_BLOCK_EMPTY,
    MEMORY_EMPTY_MESSAGE,
    MEMORY_HEADING_CATALOG,
    MEMORY_HEADING_PROJECT_DEEP,
    MEMORY_HEADING_USER_DEEP,
    MEMORY_SCOPE_DESCRIPTION,
    MEMORY_SCOPE_PROJECT,
    MEMORY_SCOPE_USER,
    MEMORY_SCOPES,
)
from app.tools.memory_tools import (
    ALL_MEMORY_TOOLS,
    MemoryInput,
    format_deep_memory,
    format_long_term_memory,
    load_long_term_memory,
    memory,
)


def _scope(deep: list[str] | None = None, titles: list[str] | None = None, total: int | None = None) -> dict:
    catalog = [
        {"short_id": f"{index:08x}", "title": title, "updated_at": 0} for index, title in enumerate(titles or [])
    ]
    return {
        "deep": [{"id": f"mem-{index}", "text": text, "created_at": index} for index, text in enumerate(deep or [])],
        "experience_catalog": catalog,
        "experience_total": len(catalog) if total is None else total,
    }


_EMPTY_SCOPE = _scope()


def _approved_config(tool_input: dict, thread_id: str) -> dict:
    attestation = build_memory_attestation(
        approval_id=f"{thread_id}:memory:test",
        decision_source="user",
        tool_name="memory",
        tool_input=tool_input,
        parent_thread_id=thread_id,
        tool_call_id="test",
    )
    return {
        "configurable": {"thread_id": thread_id},
        "metadata": {MEMORY_APPROVAL_METADATA_KEY: attestation.to_dict()},
    }


class MemoryToolsTests(unittest.IsolatedAsyncioTestCase):
    async def test_memory_read_invalid_scope(self):
        result = await memory.ainvoke({"action": "read", "scope": "invalid"})
        self.assertIn("Invalid scope", result)

    async def test_memory_read_happy_path(self):
        with patch("app.tools.memory_tools._proxy") as mock_proxy_factory:
            proxy = mock_proxy_factory.return_value
            proxy.memory_read = AsyncMock(return_value=_scope(["prefers dark mode"], ["发布流程"]))
            result = await memory.ainvoke(
                {"action": "read", "scope": MEMORY_SCOPE_USER},
                config={"configurable": {"thread_id": "thread-1"}},
            )
            self.assertIn("dark mode", result)
            self.assertIn("发布流程", result)
            proxy.memory_read.assert_awaited_once_with(MEMORY_SCOPE_USER, "thread-1")

    async def test_memory_read_empty_message(self):
        with patch("app.tools.memory_tools._proxy") as mock_proxy_factory:
            proxy = mock_proxy_factory.return_value
            proxy.memory_read = AsyncMock(return_value=_EMPTY_SCOPE)
            result = await memory.ainvoke(
                {"action": "read", "scope": MEMORY_SCOPE_PROJECT},
                config={"configurable": {"thread_id": "thread-empty"}},
            )
            self.assertEqual(result, MEMORY_EMPTY_MESSAGE)

    async def test_memory_append_happy_path(self):
        with patch("app.tools.memory_tools._proxy") as mock_proxy_factory:
            proxy = mock_proxy_factory.return_value
            proxy.memory_append = AsyncMock(return_value={"success": True, "entry": {"id": "mem-1"}})
            tool_input = {
                "action": "append",
                "scope": MEMORY_SCOPE_PROJECT,
                "kind": "experience",
                "title": "接口版本",
                "note": "API base is /v2",
            }
            approved_config = _approved_config(tool_input, "thread-1")
            result = await memory.ainvoke(
                tool_input,
                config=approved_config,
            )
            self.assertIn("saved", result.lower())
            proxy.memory_append.assert_awaited_once_with(
                MEMORY_SCOPE_PROJECT,
                "API base is /v2",
                "thread-1",
                None,
                approved_config["metadata"][MEMORY_APPROVAL_METADATA_KEY],
                kind="experience",
                title="接口版本",
            )

    async def test_append_takes_text_like_update(self):
        """append 与 update 正文同名 text；旧名 note 仍接受（见上一个用例）。"""
        with patch("app.tools.memory_tools._proxy") as mock_proxy_factory:
            proxy = mock_proxy_factory.return_value
            proxy.memory_append = AsyncMock(return_value={"success": True, "entry": {"id": "mem-1"}})
            tool_input = {
                "action": "append",
                "scope": MEMORY_SCOPE_PROJECT,
                "kind": "experience",
                "title": "接口版本",
                "text": "API base is /v2",
            }
            result = await memory.ainvoke(tool_input, config=_approved_config(tool_input, "thread-1"))

        self.assertIn("saved", result.lower())
        self.assertEqual(proxy.memory_append.await_args.args[1], "API base is /v2")

    def test_schema_exposes_text_not_note(self):
        schema = json.dumps(MemoryInput.model_json_schema())
        self.assertIn('"text"', schema)
        self.assertNotIn('"note"', schema)

    async def test_append_forwards_note_exactly_as_approved(self):
        """Rust 按收到的正文重算审批哈希，先去掉首尾空白就会和回执对不上；去空白由 Rust 落库时做。"""
        with patch("app.tools.memory_tools._proxy") as mock_proxy_factory:
            proxy = mock_proxy_factory.return_value
            proxy.memory_append = AsyncMock(return_value={"success": True, "entry": {"id": "mem-1"}})
            tool_input = {
                "action": "append",
                "scope": MEMORY_SCOPE_USER,
                "kind": "deep",
                "note": "  回复一律用简体中文\n",
            }
            await memory.ainvoke(tool_input, config=_approved_config(tool_input, "thread-1"))

        self.assertEqual(proxy.memory_append.await_args.args[1], "  回复一律用简体中文\n")

    async def test_approval_covers_kind_and_title(self):
        with patch("app.tools.memory_tools._proxy") as mock_proxy_factory:
            approved = {
                "action": "append",
                "scope": MEMORY_SCOPE_PROJECT,
                "kind": "experience",
                "title": "接口版本",
                "note": "API base is /v2",
            }
            result = await memory.ainvoke(
                {**approved, "kind": "deep"},
                config=_approved_config(approved, "thread-1"),
            )

        self.assertIn("single-call approval", result)
        mock_proxy_factory.assert_not_called()

    def test_append_requires_kind(self):
        with self.assertRaises(ValidationError):
            MemoryInput.model_validate({"action": "append", "scope": MEMORY_SCOPE_PROJECT, "note": "x"})

    async def test_append_title_error_is_readable(self):
        with patch("app.tools.memory_tools._proxy") as mock_proxy_factory:
            proxy = mock_proxy_factory.return_value
            proxy.memory_append = AsyncMock(
                side_effect=RuntimeError('{"error":"MEMORY_TITLE_REQUIRED: experience memory needs a title"}')
            )
            tool_input = {
                "action": "append",
                "scope": MEMORY_SCOPE_PROJECT,
                "kind": "experience",
                "note": "API base is /v2",
            }
            result = await memory.ainvoke(tool_input, config=_approved_config(tool_input, "thread-1"))

        self.assertTrue(result.startswith("Error: MEMORY_TITLE_REQUIRED: "))
        self.assertIn("需要标题", result)
        self.assertIn("retryable=false", result)

    async def test_memory_write_without_attestation_fails_before_proxy(self):
        with patch("app.tools.memory_tools._proxy") as mock_proxy_factory:
            result = await memory.ainvoke(
                {
                    "action": "append",
                    "scope": MEMORY_SCOPE_PROJECT,
                    "kind": "experience",
                    "title": "t",
                    "note": "must not persist",
                },
                config={"configurable": {"thread_id": "thread-1"}},
            )

        self.assertIn("single-call approval", result)
        mock_proxy_factory.assert_not_called()

    async def test_structured_memory_tools_forward_bounded_arguments(self):
        with patch("app.tools.memory_tools._proxy") as mock_proxy_factory:
            proxy = mock_proxy_factory.return_value
            proxy.memory_search = AsyncMock(return_value=[{"snippet": "Tauri"}])
            proxy.memory_get = AsyncMock(return_value={"id": "mem-1"})
            proxy.memory_update = AsyncMock(return_value={"id": "mem-1", "text": "updated"})
            proxy.memory_forget = AsyncMock(return_value={"success": True, "revision": 3})
            config = {"configurable": {"thread_id": "thread-project"}}

            search = await memory.ainvoke(
                {
                    "action": "search",
                    "scope": MEMORY_SCOPE_PROJECT,
                    "query": "Tauri",
                    "limit": 5,
                    "tags": ["architecture"],
                },
                config=config,
            )
            self.assertIn("Tauri", search)
            self.assertIn(
                "mem-1",
                await memory.ainvoke(
                    {"action": "get", "memory_id": "mem-1"},
                    config=config,
                ),
            )
            update_input = {
                "action": "update",
                "memory_id": "mem-1",
                "text": "updated",
                "expected_revision": 1,
                "tags": [],
            }
            update_config = _approved_config(update_input, "thread-project")
            self.assertIn(
                "updated",
                await memory.ainvoke(
                    update_input,
                    config=update_config,
                ),
            )
            forget_input = {
                "action": "forget",
                "memory_id": "mem-1",
                "expected_revision": 2,
            }
            forget_config = _approved_config(forget_input, "thread-project")
            self.assertEqual(
                await memory.ainvoke(
                    forget_input,
                    config=forget_config,
                ),
                "Memory forgotten.",
            )
            proxy.memory_search.assert_awaited_once_with(
                MEMORY_SCOPE_PROJECT,
                "Tauri",
                "thread-project",
                5,
                ["architecture"],
                None,
            )
            proxy.memory_get.assert_awaited_once_with("mem-1", "thread-project")
            update_approval = update_config["metadata"][MEMORY_APPROVAL_METADATA_KEY]
            forget_approval = forget_config["metadata"][MEMORY_APPROVAL_METADATA_KEY]
            proxy.memory_update.assert_awaited_once_with(
                "mem-1",
                "updated",
                "thread-project",
                1,
                [],
                update_approval,
                kind=None,
                title=None,
            )
            proxy.memory_forget.assert_awaited_once_with(
                "mem-1",
                "thread-project",
                2,
                forget_approval,
            )

    def test_exports_only_unified_memory_tool(self):
        self.assertEqual([tool.name for tool in ALL_MEMORY_TOOLS], ["memory"])

    def test_schema_is_top_level_discriminated_union(self):
        schema = MemoryInput.model_json_schema()
        self.assertEqual(schema["discriminator"]["propertyName"], "action")
        self.assertEqual(len(schema["oneOf"]), 6)

    def test_schema_exposes_scope_enum_and_binding_hint(self):
        schema = MemoryInput.model_json_schema()
        variants = {variant["$ref"].rsplit("/", 1)[-1] for variant in schema["oneOf"]}
        for name in ("MemoryReadInput", "MemorySearchInput", "MemoryAppendInput"):
            self.assertIn(name, variants)
            scope = schema["$defs"][name]["properties"]["scope"]
            self.assertEqual(scope["enum"], list(MEMORY_SCOPES))
            self.assertEqual(scope["description"], MEMORY_SCOPE_DESCRIPTION)

    async def test_append_rejects_scope_with_path_without_calling_host(self):
        tool_input = {
            "action": "append",
            "scope": "project:D:\\workspace",
            "kind": "experience",
            "title": "t",
            "note": "n",
        }
        with patch("app.tools.memory_tools._proxy") as mock_proxy_factory:
            result = await memory.ainvoke(tool_input, config=_approved_config(tool_input, "thread-scope"))
        self.assertIn("Invalid scope 'project:D:\\workspace'", result)
        self.assertIn("do not pass a path", result)
        mock_proxy_factory.assert_not_called()

    def test_each_action_rejects_unrelated_fields(self):
        with self.assertRaises(ValidationError):
            MemoryInput.model_validate({"action": "read", "scope": MEMORY_SCOPE_USER, "memory_id": "mem-1"})

    async def test_load_long_term_memory_combines_scopes(self):
        with patch("app.tools.memory_tools._proxy") as mock_proxy_factory:
            proxy = mock_proxy_factory.return_value

            async def _read(scope: str, thread_id: str) -> dict:
                self.assertEqual(thread_id, "thread-load")
                if scope == MEMORY_SCOPE_USER:
                    return _scope(["user fact"])
                return _scope(["project fact"], ["经验一"])

            proxy.memory_read = AsyncMock(side_effect=_read)
            loaded = await load_long_term_memory("thread-load")
            self.assertIn(MEMORY_HEADING_USER_DEEP, loaded.full)
            self.assertIn(MEMORY_HEADING_PROJECT_DEEP, loaded.full)
            self.assertIn("- [00000000] 经验一", loaded.full)
            self.assertIn("project fact", loaded.deep)
            self.assertNotIn(MEMORY_HEADING_CATALOG, loaded.deep)

    async def test_load_without_project_workspace_keeps_user_memory(self):
        with patch("app.tools.memory_tools._proxy") as mock_proxy_factory:
            proxy = mock_proxy_factory.return_value

            async def _read(scope: str, thread_id: str) -> dict:
                if scope == MEMORY_SCOPE_PROJECT:
                    raise RuntimeError("Error: MEMORY_PROJECT_REQUIRED: x (retryable=false)")
                return _scope(["user fact"])

            proxy.memory_read = AsyncMock(side_effect=_read)
            loaded = await load_long_term_memory("thread-load")
            self.assertEqual(loaded.full, f"{MEMORY_HEADING_USER_DEEP}\n- user fact")

    async def test_load_in_global_thread_skips_project_memory_silently(self):
        with patch("app.tools.memory_tools._proxy") as mock_proxy_factory:
            proxy = mock_proxy_factory.return_value

            async def _read(scope: str, thread_id: str) -> dict:
                if scope == MEMORY_SCOPE_PROJECT:
                    raise RuntimeError("Error: MEMORY_PROJECT_UNAVAILABLE: x (retryable=false)")
                return _scope(["user fact"])

            proxy.memory_read = AsyncMock(side_effect=_read)
            with self.assertNoLogs("app.tools.memory_tools", level="WARNING"):
                loaded = await load_long_term_memory("thread-global")
            self.assertEqual(loaded.full, f"{MEMORY_HEADING_USER_DEEP}\n- user fact")

    def test_format_without_any_memory(self):
        self.assertEqual(format_long_term_memory(_EMPTY_SCOPE, _EMPTY_SCOPE), MEMORY_BLOCK_EMPTY)
        self.assertEqual(format_long_term_memory(None, None), "")
        self.assertEqual(format_deep_memory(_EMPTY_SCOPE, _EMPTY_SCOPE), "")

    def test_format_deep_only(self):
        text = format_long_term_memory(_scope(["回复用简体中文"]), _scope(["接口走 MH\n不直连"]))
        self.assertEqual(
            text,
            f"{MEMORY_HEADING_USER_DEEP}\n- 回复用简体中文\n\n{MEMORY_HEADING_PROJECT_DEEP}\n- 接口走 MH 不直连",
        )

    def test_format_experience_only(self):
        text = format_long_term_memory(_scope(titles=["生图计价规则"]), _scope(titles=["多画板踩坑", "扣图"]))
        self.assertEqual(
            text,
            "\n".join(
                [
                    MEMORY_HEADING_CATALOG,
                    "### Project (2)",
                    "- [00000000] 多画板踩坑",
                    "- [00000001] 扣图",
                    "### Global (1)",
                    "- [00000000] 生图计价规则",
                ]
            ),
        )

    def test_format_catalog_over_limit_points_to_search(self):
        titles = [f"经验{index}" for index in range(30)]
        text = format_long_term_memory(_EMPTY_SCOPE, _scope(titles=titles, total=42))
        self.assertIn("### Project (42)", text)
        self.assertTrue(text.endswith('- 12 more; find them with memory(action="search")'))

    async def test_request_context_thread_wins_over_child_graph_namespace(self):
        token = current_thread_id.set("parent-thread")
        try:
            with patch("app.tools.memory_tools._proxy") as mock_proxy_factory:
                proxy = mock_proxy_factory.return_value
                proxy.memory_read = AsyncMock(return_value=_scope(["project fact"]))
                await memory.ainvoke(
                    {"action": "read", "scope": MEMORY_SCOPE_PROJECT},
                    config={"configurable": {"thread_id": "fork-skill-child"}},
                )
                proxy.memory_read.assert_awaited_once_with(MEMORY_SCOPE_PROJECT, "parent-thread")
        finally:
            current_thread_id.reset(token)

    async def test_child_graph_namespace_is_not_used_as_project_thread(self):
        with patch("app.tools.memory_tools._proxy") as mock_proxy_factory:
            result = await memory.ainvoke(
                {"action": "read", "scope": MEMORY_SCOPE_PROJECT},
                config={"configurable": {"thread_id": "fork-skill-child"}},
            )

            self.assertIn("missing parent thread context", result)
            mock_proxy_factory.assert_not_called()

    async def test_metadata_parent_thread_recovers_missing_contextvar(self):
        with patch("app.tools.memory_tools._proxy") as mock_proxy_factory:
            proxy = mock_proxy_factory.return_value
            proxy.memory_read = AsyncMock(return_value=_scope(["project fact"]))
            await memory.ainvoke(
                {"action": "read", "scope": MEMORY_SCOPE_PROJECT},
                config={
                    "metadata": {
                        "parent_thread_id": "parent-thread",
                        "thread_id": "subagent-child",
                    }
                },
            )

            proxy.memory_read.assert_awaited_once_with(MEMORY_SCOPE_PROJECT, "parent-thread")

    async def test_missing_thread_context_fails_before_proxy(self):
        with patch("app.tools.memory_tools._proxy") as mock_proxy_factory:
            result = await memory.ainvoke({"action": "read", "scope": MEMORY_SCOPE_USER})

            self.assertIn("missing parent thread context", result)
            mock_proxy_factory.assert_not_called()


if __name__ == "__main__":
    unittest.main()
