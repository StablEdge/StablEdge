"""Harness（Agent Complex）发给 Executor 的系统消息内容（方案 §4.1 `task`/`todos`、§4.3 `harness`）。

任务说明书写进 head 的 ``task``，Planner 进度写进 head 的 ``todos``（只发变化）；当前 todo 的
验收要求与操作协议、验收整改意见写进 foot 的 ``harness``。说明书不进 system：它每轮由 Planner
重新生成，放在 system 里会让下一轮整段前缀缓存失效。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from app.agent.prompts.definition_keys import HEAD_TASK, HEAD_TODOS
from app.agent.prompts.workspace_head import todos_done_marker, todos_marker

_UNSPECIFIED_CRITERIA = "Not specified; review against the task brief"
_UNSPECIFIED_ARTIFACTS = "Not specified"
_UNSPECIFIED_VERIFICATION = "Run the verification the task requires"
_ITEM_SEPARATOR = "; "
_DEFAULT_FEEDBACK = "Complete the missing steps, verify again, and resubmit for review."
_POINTER_PROTOCOL = (
    "This is a Planner L1 stage. First use todo_write to create fine-grained Executor L2 steps. "
    "If the restored snapshot already has a checklist, check it and keep updating it. "
    "This checklist serves only the current L1; do not rewrite or replace the Planner plan.\n"
    "After the necessary self-check, call complete_current_todo to submit for review. "
    "A plain text reply does not complete or advance the todo."
)


def _listed(value: Any, fallback: str) -> str:
    """todo 归一后这几项是字符串列表（`harness_protocol.normalize_todo`），直接拼会写出 Python 列表字面量。"""
    items = [str(item).strip() for item in value] if isinstance(value, list | tuple) else [str(value or "").strip()]
    text = _ITEM_SEPARATOR.join(item for item in items if item)
    return text or fallback


def _position(plan_todos: Sequence[Mapping[str, Any]], index: int) -> str:
    return f"{index + 1}/{len(plan_todos)}"


def plan_progress_value(plan_todos: Sequence[Mapping[str, Any]], index: int) -> str:
    """Planner 进度：当前 L1 的 ``<todos(index+1/n):名>``，名字截断与转义同 Lite。

    下标越过末尾表示全部完成，写完成标记；没有清单或下标为负时为空。
    """
    if not plan_todos or index < 0:
        return ""
    if index >= len(plan_todos):
        return todos_done_marker(len(plan_todos))
    return todos_marker(index + 1, len(plan_todos), str(plan_todos[index].get("content") or ""))


def harness_head(task_brief: str, plan_todos: Sequence[Mapping[str, Any]], index: int) -> dict[str, str]:
    return {HEAD_TASK: task_brief, HEAD_TODOS: plan_progress_value(plan_todos, index)}


def todo_pointer_text(plan_todos: Sequence[Mapping[str, Any]], index: int) -> str:
    """进入一个 L1 todo 时的要求；todo 本身写在 head 的 todos。"""
    todo = plan_todos[index]
    return (
        f"Start todo {_position(plan_todos, index)} (content in todos).\n"
        f"Acceptance criteria: {_listed(todo.get('acceptance_criteria'), _UNSPECIFIED_CRITERIA)}\n"
        f"Expected artifacts: {_listed(todo.get('expected_artifacts'), _UNSPECIFIED_ARTIFACTS)}\n"
        f"Suggested verification: {_listed(todo.get('verification'), _UNSPECIFIED_VERIFICATION)}\n"
        f"{_POINTER_PROTOCOL}"
    )


def review_failed_text(plan_todos: Sequence[Mapping[str, Any]], index: int, reason: str, feedback: str) -> str:
    return f"Review failed (todo {_position(plan_todos, index)}): {reason}\nRequired fixes: {feedback or _DEFAULT_FEEDBACK}"
