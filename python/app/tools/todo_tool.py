"""Session-scoped todo list tool.

Lets the agent create and maintain a visible task checklist during any
conversation — not just inside the plan workflow.  Each call replaces the
entire list (like Claude Code's ``TodoWrite``).

The validated list is dispatched as a ``todo_update`` custom event so the
SSE generator can forward it to the frontend in real time.
"""

from __future__ import annotations

import logging
from typing import Any

from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.names import CUSTOM_EVENT_TODO_UPDATE
from app.agent.prompts.workspace_head import todos_pairs_marker
from app.agent.services.thread_todo_cache import remember as remember_todos
from app.primitives.config import RunnableConfig
from app.primitives.tools import tool

logger = logging.getLogger(__name__)

TODO_TOOL_NAME = "todo_write"
_VALID_STATUSES = {"pending", "in_progress", "completed"}


def normalize_todos(raw: list[dict[str, Any]]) -> list[dict[str, str]]:
    """Normalize the shared Lite/Complex Executor todo wire contract."""
    result: list[dict[str, str]] = []
    for idx, item in enumerate(raw, start=1):
        if not isinstance(item, dict):
            continue
        content = str(item.get("content") or "").strip()
        if not content:
            continue
        active_form = str(item.get("activeForm") or item.get("active_form") or "").strip()
        status = str(item.get("status") or "pending").strip()
        if status not in _VALID_STATUSES:
            status = "pending"
        todo_id = str(item.get("id") or f"todo-{idx}").strip()
        result.append(
            {
                "id": todo_id,
                "content": content,
                "activeForm": active_form or content,
                "status": status,
            }
        )
    return result


@tool
async def todo_write(todos: list[dict], config: RunnableConfig) -> str:
    """Replace the session task checklist displayed to the user.

    Each item requires:
      - content (str): imperative description, e.g. "Fix auth bug"
      - activeForm (str): present-continuous form shown while running, e.g. "Fixing auth bug"
      - status: "pending" | "in_progress" | "completed"
      - id (str, optional): stable identifier like "todo-1"

    Rules:
      - Replace the entire checklist, preserving IDs and completed items.
        Remove canceled or inapplicable steps. Outside Planner stages, use []
        to clear the list if every step was canceled.
      - Keep exactly ONE item in_progress while working, none when finished.
      - Mark each item completed as soon as it is done. Update the list before
        the final reply. Never mark blocked work completed or redo work just for the list.
      - Use it proactively for complex multi-step work; skip simple questions
        and single-step tasks.
    """
    metadata = config.get("metadata", {}) or {}
    validated = normalize_todos(todos)
    if not validated and (todos or metadata.get("harness")):
        return "No valid todo items provided."

    in_progress_count = sum(1 for t in validated if t["status"] == "in_progress")
    if in_progress_count > 1:
        logger.warning("todo_write: %d items marked in_progress (expected 1)", in_progress_count)

    # Complex 由 Tool Node 在原子写入 L2 权威状态后发专属层级事件，避免
    # 同一清单同时落成 Lite todo_list 与 Planner 子清单两个 UI 真相源。
    if not metadata.get("harness"):
        await dispatch(CUSTOM_EVENT_TODO_UPDATE, {"todos": validated}, strict=True)
    # 快路径不能早于严格派发：失败的写入不能成为下一次查询看到的进度。
    remember_todos(metadata, validated)
    if not validated:
        return "Todo list cleared."
    logger.info(
        "todo_write: %d items (%d done)", len(validated), sum(1 for t in validated if t["status"] == "completed")
    )

    # 回执只报告最新进度；未完成时的收尾提醒由轮初或压缩后的 head 统一发送。
    marker = todos_pairs_marker([(t["content"], t["status"]) for t in validated])
    return f"Todo list updated ({len(validated)} items). {marker}"


ALL_TODO_TOOLS = [todo_write]
