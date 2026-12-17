"""todo 清单内存快路径：进度口径、子代理 / harness 不改父对话的快路径、容量上限。"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest

from app.agent.services import thread_todo_cache as cache
from app.agent.services.thread_runtime_constants import META_PARENT_THREAD_ID, META_SUBAGENT_WORKER_ID
from app.runtime.context import current_thread_id
from app.tools.todo_tool import todo_write

PARENT = "thread-todo-parent"
PARENT_LIST = [{"content": "主对话第一步", "activeForm": "正在做主对话第一步", "status": "in_progress"}]
CHILD_LIST = [{"content": "子代理自己的步骤", "status": "in_progress"}]


@pytest.fixture(autouse=True)
def _clean() -> Iterator[None]:
    cache.clear()
    token = current_thread_id.set(PARENT)
    yield
    current_thread_id.reset(token)
    cache.clear()


async def _write(todos: list[dict[str, Any]], metadata: dict[str, Any]) -> str:
    with patch("app.tools.todo_tool.dispatch", new=AsyncMock()):
        return await todo_write.ainvoke({"todos": todos}, config={"metadata": metadata})


def test_progress_follows_head_marker_rules() -> None:
    todos = [
        {"content": "a", "activeForm": "doing a", "status": "completed"},
        {"content": "b", "activeForm": "doing b", "status": "in_progress"},
        {"content": "c", "activeForm": "doing c", "status": "pending"},
    ]
    assert cache.todo_progress(todos, 5) == {
        "index": 2,
        "total": 3,
        "done": 1,
        "current": "doing b",
        "status": "in_progress",
        "at_ms": 5,
    }
    pending = [{"content": "a", "status": "completed"}, {"content": "b", "status": "pending"}]
    assert cache.todo_progress(pending) == {"index": 2, "total": 2, "done": 1, "current": "b", "status": "pending"}
    done = [{"content": "a", "status": "completed"}]
    assert cache.todo_progress(done) == {"index": 1, "total": 1, "done": 1, "status": "completed"}
    assert cache.todo_progress([{"content": " "}]) is None


@pytest.mark.asyncio
async def test_thread_own_call_is_remembered() -> None:
    result = await _write(PARENT_LIST, {})

    assert result.startswith("Todo list updated (1 items).")
    progress = cache.latest_progress(PARENT)
    assert progress is not None
    assert progress["current"] == "正在做主对话第一步"
    assert progress["at_ms"] > 0


@pytest.mark.asyncio
async def test_subagent_call_does_not_touch_parent_fast_path() -> None:
    """子代理里 current_thread_id 是父对话 id：它的清单不得覆盖主对话的快路径，工具照常成功。"""
    await _write(PARENT_LIST, {})
    before = cache.latest(PARENT)

    child_meta = {META_SUBAGENT_WORKER_ID: "w-1", META_PARENT_THREAD_ID: PARENT}
    result = await _write(CHILD_LIST, child_meta)

    assert result.startswith("Todo list updated (1 items).")
    assert cache.latest(PARENT) is before
    assert cache.latest_progress(PARENT)["current"] == "正在做主对话第一步"


@pytest.mark.asyncio
async def test_harness_and_threadless_calls_are_not_remembered() -> None:
    await _write(CHILD_LIST, {cache.META_HARNESS: True})
    assert cache.latest(PARENT) is None

    current_thread_id.set(None)
    assert cache.remember({}, CHILD_LIST) is False


def test_cache_evicts_oldest_thread_beyond_cap() -> None:
    for n in range(cache.TODO_CACHE_MAX_THREADS + 1):
        current_thread_id.set(f"thread-{n}")
        assert cache.remember({}, PARENT_LIST) is True

    assert cache.latest("thread-0") is None
    assert cache.latest(f"thread-{cache.TODO_CACHE_MAX_THREADS}") is not None
