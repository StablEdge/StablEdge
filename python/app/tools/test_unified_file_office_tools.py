from __future__ import annotations

import json
from unittest.mock import AsyncMock, patch

import pytest
from pydantic import ValidationError

from app.agent.eventbus.bus import EventBus
from app.agent.eventbus.constants import KIND_TOOL_START
from app.agent.eventbus.scope import use_bus
from app.agent.nodes.tool_bus import invoke_tool_on_bus
from app.agent.runtime.node_frame import NodeFrame, entered_node
from app.runtime.context import current_thread_id
from app.tools.file_ops import ALL_FILE_TOOLS, text_file
from app.tools.office_tool import ALL_OFFICE_TOOLS, office
from app.tools.tool_errors import ToolArgumentError

_FRAME = NodeFrame("root-1", "node-1", "tools", 1, "primary", "thread-1")


def _branch_properties(schema: dict, action: str) -> set[str]:
    ref = schema["discriminator"]["mapping"][action]
    return set(schema["$defs"][ref.rsplit("/", 1)[-1]]["properties"])


def test_text_file_exports_one_top_level_discriminated_union() -> None:
    assert [tool.name for tool in ALL_FILE_TOOLS] == ["text_file"]
    schema = text_file.args_schema
    assert schema["discriminator"]["propertyName"] == "action"
    assert set(schema["discriminator"]["mapping"]) == {"read", "search", "create", "modify"}
    assert _branch_properties(schema, "read") == {"action", "path", "offset", "limit", "encoding", "files"}
    assert _branch_properties(schema, "create") == {"action", "path", "content"}
    assert _branch_properties(schema, "modify") == {"action", "path", "old_text", "new_text", "edits", "delete_text"}


@pytest.mark.asyncio
async def test_text_file_dispatches_modify_and_preserves_diff_fields() -> None:
    proxy = AsyncMock()
    proxy.file_read = AsyncMock(return_value="before TARGET after")
    proxy.file_write = AsyncMock(return_value=None)
    proxy.path_classify = AsyncMock(return_value={"decision": "allow"})
    with patch("app.tools.file_ops._proxy", return_value=proxy):
        result = await text_file.ainvoke(
            {"action": "modify", "path": "a.txt", "old_text": "TARGET", "new_text": "DONE"}
        )

    assert "Modified" in result
    proxy.path_classify.assert_awaited_once()
    proxy.file_write.assert_awaited_once_with("a.txt", "before DONE after", thread_id=None)


@pytest.mark.asyncio
async def test_text_file_modify_applies_non_adjacent_edits_in_one_write() -> None:
    proxy = AsyncMock()
    proxy.file_read = AsyncMock(return_value="a\nOLD1\nb\nc\nOLD2\nd\n")
    proxy.file_write = AsyncMock(return_value=None)
    proxy.path_classify = AsyncMock(return_value={"decision": "allow"})
    with patch("app.tools.file_ops._proxy", return_value=proxy):
        result = await text_file.ainvoke(
            {
                "action": "modify",
                "path": "a.txt",
                "edits": [
                    {"old_text": "OLD2", "new_text": "NEW2\nNEW2b"},
                    {"old_text": "OLD1", "new_text": "NEW1"},
                ],
            }
        )

    assert "(lines 2-2, 5-6)" in result
    proxy.file_write.assert_awaited_once_with("a.txt", "a\nNEW1\nb\nc\nNEW2\nNEW2b\nd\n", thread_id=None)


@pytest.mark.parametrize(
    "args",
    [
        {"path": "a.txt"},
        {"path": "a.txt", "old_text": "x"},
        {"path": "a.txt", "old_text": "x", "new_text": "y", "edits": [{"old_text": "a", "new_text": "b"}]},
        {"path": "a.txt", "edits": []},
        {"path": "a.txt", "delete_text": "x", "old_text": "x"},
        {"path": "a.txt", "delete_text": "x", "edits": [{"old_text": "a", "new_text": "b"}]},
        {"path": "a.txt", "delete_text": ""},
    ],
)
@pytest.mark.asyncio
async def test_text_file_modify_requires_exactly_one_edit_form(args: dict) -> None:
    proxy = AsyncMock()
    with patch("app.tools.file_ops._proxy", return_value=proxy), pytest.raises(ValueError):
        await text_file.ainvoke({"action": "modify", **args})
    proxy.file_write.assert_not_called()


@pytest.mark.parametrize(
    "args",
    [
        # 新写法：不依赖空字符串（最外层空串会在上游丢失）。
        {"delete_text": "TARGET "},
        # 旧写法照常可用。
        {"old_text": "TARGET ", "new_text": ""},
    ],
)
@pytest.mark.asyncio
async def test_text_file_modify_deletes_text(args: dict) -> None:
    proxy = AsyncMock()
    proxy.file_read = AsyncMock(return_value="before TARGET after")
    proxy.file_write = AsyncMock(return_value=None)
    proxy.path_classify = AsyncMock(return_value={"decision": "allow"})
    with patch("app.tools.file_ops._proxy", return_value=proxy):
        result = await text_file.ainvoke({"action": "modify", "path": "a.txt", **args})

    assert "Modified" in result
    proxy.file_write.assert_awaited_once_with("a.txt", "before after", thread_id=None)


@pytest.mark.asyncio
async def test_text_file_rejects_fields_from_another_action() -> None:
    with pytest.raises(ToolArgumentError, match="不支持参数 read.content"):
        await text_file.ainvoke({"action": "read", "path": "a.txt", "content": "not allowed"})


@pytest.mark.asyncio
async def test_text_file_does_not_emit_legacy_nested_tool_events() -> None:
    proxy = AsyncMock()
    proxy.file_read_range = AsyncMock(
        return_value={
            "content": "hello",
            "start_line": 0,
            "returned_lines": 1,
            "truncated": False,
            "next_offset": None,
        }
    )
    bus = EventBus()
    with patch("app.tools.file_ops._proxy", return_value=proxy), use_bus(bus), entered_node(_FRAME):
        await invoke_tool_on_bus(text_file, {"action": "read", "path": "a.txt"}, {"metadata": {}}, "call-1")
    bus.close()
    started = [event.name async for event in bus.stream() if event.kind == KIND_TOOL_START]
    assert started == ["text_file"]


def test_office_exports_one_top_level_discriminated_union() -> None:
    assert [tool.name for tool in ALL_OFFICE_TOOLS] == ["office"]
    schema = office.args_schema
    assert schema["discriminator"]["propertyName"] == "action"
    assert set(schema["discriminator"]["mapping"]) == {
        "read_content",
        "read_range",
        "inspect_layout",
        "create_blank",
        "apply_changes",
        "checkpoint",
        "list_versions",
        "restore_version",
    }
    assert _branch_properties(schema, "read_content") == {"action", "path", "kind"}
    assert _branch_properties(schema, "read_range") == {"action", "path", "range", "sheet"}
    assert _branch_properties(schema, "apply_changes") == {
        "action",
        "path",
        "kind",
        "action_name",
        "change_set",
    }
    assert _branch_properties(schema, "restore_version") == {
        "action",
        "path",
        "action_name",
        "version_id",
    }


@pytest.mark.asyncio
async def test_office_dispatches_docx_change_set() -> None:
    proxy = AsyncMock()
    proxy.office_docx_apply = AsyncMock(return_value={"success": True})
    token = current_thread_id.set("thread-office")
    try:
        with patch("app.tools.office_docx_tool._proxy", return_value=proxy):
            result = await office.ainvoke(
                {
                    "action": "apply_changes",
                    "path": "report.docx",
                    "kind": "docx",
                    "action_name": "更新正文",
                    "change_set": {"doc_kind": "docx", "ops": []},
                }
            )
    finally:
        current_thread_id.reset(token)

    assert json.loads(result)["success"] is True
    proxy.office_docx_apply.assert_awaited_once_with(
        "report.docx",
        {"doc_kind": "docx", "ops": []},
        thread_id="thread-office",
        action_name="更新正文",
    )


@pytest.mark.asyncio
async def test_office_dispatches_read_and_version_actions() -> None:
    read_proxy = AsyncMock()
    read_proxy.office_pptx_inspect = AsyncMock(return_value={"slides": [{"index": 0, "texts": ["统一读取"]}]})
    with patch("app.tools.office_read_tool._proxy", return_value=read_proxy):
        read_result = await office.ainvoke({"action": "read_content", "path": "deck.pptx", "kind": "auto"})
    assert "统一读取" in read_result

    version_proxy = AsyncMock()
    version_proxy.office_version_list = AsyncMock(return_value=[{"versionId": "v1"}])
    version_proxy.office_version_restore = AsyncMock(return_value={"restored": True})
    token = current_thread_id.set("thread-office")
    try:
        with patch("app.tools.office_version_tool._proxy", return_value=version_proxy):
            versions = await office.ainvoke({"action": "list_versions", "path": "deck.pptx"})
            restored = await office.ainvoke(
                {
                    "action": "restore_version",
                    "path": "deck.pptx",
                    "action_name": "恢复版本",
                    "version_id": "v1",
                }
            )
    finally:
        current_thread_id.reset(token)
    assert json.loads(versions)[0]["versionId"] == "v1"
    assert json.loads(restored)["restored"] is True
    version_proxy.office_version_list.assert_awaited_once_with("deck.pptx", "thread-office")
    version_proxy.office_version_restore.assert_awaited_once_with("deck.pptx", "thread-office", "v1")


@pytest.mark.asyncio
async def test_office_rejects_fields_from_another_action() -> None:
    with pytest.raises(ValidationError):
        await office.ainvoke(
            {
                "action": "inspect_layout",
                "path": "report.docx",
                "kind": "docx",
                "title": "not allowed",
            }
        )
