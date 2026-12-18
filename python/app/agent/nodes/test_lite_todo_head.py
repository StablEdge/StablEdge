"""普通清单只提醒未完成项；保存最新的真实进度供压缩补发，不改 Planner。"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, patch

import pytest

from app.agent.constants import TOOL_RESULT_INVOKED_KEY
from app.agent.nodes.definition_reissue import reissue_head_after_compact
from app.agent.nodes.definition_reminder import apply_definition_reminder
from app.agent.prompts.definition import HEAD_VALUES_STATE_KEY, SEEN_STATE_KEY, compose_message
from app.agent.prompts.definition_keys import HEAD_TODOS
from app.agent.prompts.definition_providers import TURN_START, compute_values
from app.api.agent.contracts import HistoryItem, TodoSnapshotItem
from app.api.agent.definition_message import TURN_PROVIDERS, decide_turn_head
from app.tools.todo_tool import TODO_TOOL_NAME, todo_write

_PROVIDERS = [p for p in TURN_PROVIDERS if p.key == HEAD_TODOS]
_ACTIVE = [{"content": "第一项", "status": "completed"}, {"content": "改<接口>\n再核对", "status": "in_progress"}]
_DONE = [{"content": item["content"], "status": "completed"} for item in _ACTIVE]


async def _head(items: list[dict[str, str]]) -> dict[str, str | None]:
    ctx = {"todos": [TodoSnapshotItem(**item) for item in items], "harness": False, "harness_snapshot": None}
    return await compute_values(_PROVIDERS, TURN_START, ctx)


@pytest.mark.asyncio
async def test_lite_reminds_each_turn_until_done_even_if_the_name_looks_finished() -> None:
    values = await _head(_ACTIVE)
    history: list[HistoryItem] = []
    for _ in range(2):
        head, _seen = decide_turn_head(values, history, {})
        text = compose_message(head=head.entries, body="继续")
        [line] = [line for line in text.splitlines() if line.startswith("todos:")]
        assert line.startswith("todos: <todos(2/2):改&lt;接口&gt; 再核对> ")
        assert "Right after finishing each item, mark it completed with todo_write" in line
        assert "before replying" in line and "remove canceled or no-longer-applicable ones" in line
        assert "Don't extend or redo work" in line and "never mark blocked work as completed" in line
        history.append(HistoryItem(role="user", type="human", content=text, definition_state=head.state))
    assert await _head(_DONE) == {}
    done, _ = decide_turn_head(await _head(_DONE), history, {})
    assert HEAD_TODOS not in done.entries and HEAD_TODOS not in done.state["keys"]
    assert "todo_write" not in compose_message(head=done.entries, body="收到")
    active = await _head([{"content": "All done", "status": "pending"}])
    assert "todo_write" in str(active[HEAD_TODOS])
    assert await _head([]) == {HEAD_TODOS: ""}


def _write(items: list[dict[str, str]], **flags: bool) -> tuple[None, dict[str, Any]]:
    return None, {
        "tool_name": TODO_TOOL_NAME,
        "tool_input": {"todos": items},
        "success": True,
        TOOL_RESULT_INVOKED_KEY: True,
        **flags,
    }


@pytest.mark.asyncio
async def test_compaction_only_reissues_latest_successful_lite_progress() -> None:
    state = {SEEN_STATE_KEY: {}, HEAD_VALUES_STATE_KEY: {HEAD_TODOS: "old", "scope": "here"}}
    update: dict[str, Any] = {HEAD_VALUES_STATE_KEY: {HEAD_TODOS: "old", "scope": "here", "focus": "new"}}
    batch = [_write(_DONE), _write(_ACTIVE), _write(_DONE, success=False), _write(_DONE, invoked=False), _write([{}])]
    await apply_definition_reminder(state, update, batch, None, {})
    assert update[HEAD_VALUES_STATE_KEY] == {**await _head(_ACTIVE), "scope": "here", "focus": "new"}
    assert state[HEAD_VALUES_STATE_KEY][HEAD_TODOS] == "old"
    state.update(update)
    _, _, record = await reissue_head_after_compact(state, [])
    assert record and f"todos: {(await _head(_ACTIVE))[HEAD_TODOS]}\n" in record.text
    for items in (_DONE, []):
        finished: dict[str, Any] = {}
        await apply_definition_reminder(state, finished, [_write(items)], None, {})
        _, _, record = await reissue_head_after_compact({**state, **finished}, [])
        assert record and "todos:" not in record.text and "todo_write" not in record.text
    untouched: dict[str, Any] = {}
    await apply_definition_reminder({**state, "harness": True}, untouched, [_write(_DONE)], None, {})
    assert HEAD_VALUES_STATE_KEY not in untouched


@pytest.mark.asyncio
async def test_lite_may_remove_all_canceled_steps_but_invalid_input_is_not_a_clear() -> None:
    with patch("app.tools.todo_tool.dispatch", new=AsyncMock()) as event:
        assert await todo_write.ainvoke({"todos": [{"content": "  "}]}, config={}) == "No valid todo items provided."
        event.assert_not_awaited()
        assert await todo_write.ainvoke({"todos": []}, config={}) == "Todo list cleared."
        assert event.await_args.args[1] == {"todos": []}
        event.reset_mock()
        assert await todo_write.ainvoke({"todos": []}, config={"metadata": {"harness": True}}) == (
            "No valid todo items provided."
        )
        event.assert_not_awaited()
