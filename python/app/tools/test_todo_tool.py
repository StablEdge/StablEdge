"""todo_write 的返回文本带上与 head 相同的 todos 标记。"""

from __future__ import annotations

import pytest

from app.agent.prompts.workspace_head import TODOS_ALL_DONE, todos_value
from app.api.agent.contracts import TodoSnapshotItem
from app.tools.todo_tool import todo_write

#: Complex 档不发 todo_update 事件，测试不需要回调上下文。
_CONFIG = {"metadata": {"harness": True}}


async def _write(todos: list[dict]) -> str:
    return await todo_write.ainvoke({"todos": todos}, config=_CONFIG)


@pytest.mark.asyncio
async def test_result_carries_the_same_marker_as_head() -> None:
    todos = [
        {"content": "读代码", "status": "completed"},
        {"content": "改<接口>\n第二行", "status": "in_progress"},
        {"content": "补测试"},
    ]
    result = await _write(todos)
    expected = todos_value([TodoSnapshotItem(content=t["content"], status=t.get("status", "pending")) for t in todos])
    assert result == f"Todo list updated (3 items). {expected}"
    assert expected == "<todos(2/3):改&lt;接口&gt; 第二行>"


@pytest.mark.asyncio
async def test_result_marks_all_done_and_rejects_empty_lists() -> None:
    result = await _write([{"content": "a", "status": "completed"}, {"content": "b", "status": "completed"}])
    assert result == f"Todo list updated (2 items). <todos(2/2):{TODOS_ALL_DONE}>"
    assert await _write([{"content": "  "}]) == "No valid todo items provided."


@pytest.mark.asyncio
async def test_result_points_at_the_first_unfinished_item_without_in_progress() -> None:
    result = await _write([{"content": "a", "status": "completed"}, {"content": "b"}, {"content": "c"}])
    assert result.endswith(" <todos(2/3):b>")
