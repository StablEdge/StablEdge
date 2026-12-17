"""对话 todo 清单的内存快路径：``conversation(action="status")`` 的 ``todo`` 先读这里（0.4.6）。

``todo_write`` 校验通过后按 ``current_thread_id`` 记一份 ``(todos, at_ms)``。宿主库里的 ``todo_list`` 段最多
滞后约 2s（前端节流保存），重启后由宿主兜底（Host ``recall/conversation_status_extra.rs``）。

子代理里的 ``current_thread_id`` 是**父对话** id（ContextVar 从父任务继承，``delegate_idle_restore`` 也显式设成
父对话），所以子代理（config metadata 带 ``subagent_worker_id``）与 Complex harness 的调用一律不记，免得覆盖
主对话的清单；它们的清单只显示在各自的子任务卡上，工具照常成功。

进度口径与 ``workspace_head.todos_pairs_marker`` 一致：当前项取第一个进行中的项，没有就取第一个未完成的项。
"""

from __future__ import annotations

import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from app.agent.services.thread_runtime_constants import META_SUBAGENT_WORKER_ID
from app.runtime.context import current_thread_id

#: Complex 执行器的 metadata 标记：它的清单是 L2 权威状态里的子清单，不是对话的清单。
META_HARNESS = "harness"
#: 最多记多少个对话的清单，超出时淘汰最早写入的。
TODO_CACHE_MAX_THREADS = 256

TODO_STATUS_PENDING = "pending"
TODO_STATUS_IN_PROGRESS = "in_progress"
TODO_STATUS_COMPLETED = "completed"
_TODO_CONTENT = "content"
_TODO_STATUS = "status"
_TODO_ACTIVE_FORM = "activeForm"

#: 进度条目的键；与 Host ``TodoFacts`` 序列化字段一致。
FIELD_INDEX = "index"
FIELD_TOTAL = "total"
FIELD_DONE = "done"
FIELD_CURRENT = "current"
FIELD_STATUS = "status"
FIELD_AT_MS = "at_ms"

_MS_PER_SECOND = 1000


@dataclass(frozen=True)
class TodoRecord:
    """一个对话最近一次 ``todo_write`` 写下的清单。"""

    todos: tuple[dict[str, str], ...]
    at_ms: int


_latest: dict[str, TodoRecord] = {}


def is_thread_own_list(metadata: Mapping[str, Any] | None) -> bool:
    """这次 ``todo_write`` 是不是对话自己的清单（子代理与 harness 不是）。"""
    meta = metadata or {}
    return not meta.get(META_HARNESS) and not meta.get(META_SUBAGENT_WORKER_ID)


def remember(metadata: Mapping[str, Any] | None, todos: Sequence[Mapping[str, str]]) -> bool:
    """记下当前对话的清单；子代理、harness 或没有对话 id 时不记，返回是否记了。"""
    thread_id = current_thread_id.get() or ""
    if not thread_id or not is_thread_own_list(metadata):
        return False
    _latest.pop(thread_id, None)
    _latest[thread_id] = TodoRecord(
        todos=tuple(dict(item) for item in todos),
        at_ms=int(time.time() * _MS_PER_SECOND),
    )
    while len(_latest) > TODO_CACHE_MAX_THREADS:
        _latest.pop(next(iter(_latest)))
    return True


def latest(thread_id: str) -> TodoRecord | None:
    """本进程记下的该对话最近一份清单；没有时为 ``None``。"""
    return _latest.get(thread_id)


def clear() -> None:
    """清空快路径（测试用）。"""
    _latest.clear()


def todo_progress(todos: Sequence[Mapping[str, Any]], at_ms: int | None = None) -> dict[str, Any] | None:
    """清单 → ``{index, total, done, current?, status, at_ms?}``；没有一条有内容的项时返回 ``None``。"""
    named = [item for item in todos if str(item.get(_TODO_CONTENT) or "").strip()]
    if not named:
        return None
    statuses = [str(item.get(_TODO_STATUS) or "") for item in named]
    progress: dict[str, Any] = {
        FIELD_TOTAL: len(named),
        FIELD_DONE: sum(1 for status in statuses if status == TODO_STATUS_COMPLETED),
    }
    active = [n for n, status in enumerate(statuses) if status == TODO_STATUS_IN_PROGRESS]
    pending = [n for n, status in enumerate(statuses) if status != TODO_STATUS_COMPLETED]
    if active:
        item = named[active[0]]
        label = str(item.get(_TODO_ACTIVE_FORM) or "").strip() or str(item.get(_TODO_CONTENT)).strip()
        progress.update({FIELD_INDEX: active[0] + 1, FIELD_CURRENT: label, FIELD_STATUS: TODO_STATUS_IN_PROGRESS})
    elif pending:
        label = str(named[pending[0]].get(_TODO_CONTENT)).strip()
        progress.update({FIELD_INDEX: pending[0] + 1, FIELD_CURRENT: label, FIELD_STATUS: TODO_STATUS_PENDING})
    else:
        progress.update({FIELD_INDEX: len(named), FIELD_STATUS: TODO_STATUS_COMPLETED})
    if at_ms is not None:
        progress[FIELD_AT_MS] = at_ms
    return progress


def latest_progress(thread_id: str) -> dict[str, Any] | None:
    """本进程记下的清单进度；没有记过时为 ``None``（由宿主兜底）。"""
    record = latest(thread_id)
    return None if record is None else todo_progress(record.todos, record.at_ms)
