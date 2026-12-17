"""Harness evidence and todo submission handling for the tool node."""

import logging
from typing import Any

from app.agent.constants import (
    HARNESS_STATE_SCHEMA_VERSION,
    TODO_ACTIVE_STATUSES,
    TODO_STATUS_AWAITING_REVIEW,
)
from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.names import CUSTOM_EVENT_TODO_STATUS
from app.agent.harness_protocol import (
    append_tool_evidence,
    build_checkpoint,
    expected_submission_id,
    make_submission,
)
from app.agent.state import AgentState
from app.primitives.config import RunnableConfig
from app.primitives.messages import ToolMessage
from app.tools.harness_tool import HARNESS_COMPLETE_TOOL_NAME
from app.tools.todo_tool import normalize_todos

logger = logging.getLogger(__name__)


async def _apply_harness_results(
    state: AgentState,
    executed: list[tuple[ToolMessage, dict[str, Any]]],
    config: RunnableConfig,
) -> tuple[list[tuple[ToolMessage, dict[str, Any]]], dict[str, Any]]:
    """Atomically accumulate evidence and accept at most one current-todo submission."""
    if not state.get("harness"):
        return executed, {}
    todos = [dict(todo) for todo in state.get("plan_todos", [])]
    index = int(state.get("current_todo_index", 0))
    if index < 0 or index >= len(todos):
        return executed, {}
    current = todos[index]
    current_status = str(current.get("status") or "")
    submission_indexes = [
        position
        for position, (_, result) in enumerate(executed)
        if result.get("tool_name") == HARNESS_COMPLETE_TOOL_NAME
    ]
    submissions = {key: list(value) for key, value in state.get("todo_submissions", {}).items()}
    history = submissions.get(str(current.get("id") or ""), [])
    if current_status == TODO_STATUS_AWAITING_REVIEW and submission_indexes and history:
        # Node replay must be a no-op: retain the originally frozen evidence/cursor.
        return executed, {"_skip_tool_result_append": True}

    old_count = max(
        len(state.get("tool_results", [])),
        int(state.get("reviewed_tool_results_count", 0)),
    )
    results = [result for _, result in executed]
    evidence = append_tool_evidence(
        state.get("current_evidence_manifest"),
        results,
        cursor_end=old_count + len(results),
    )
    update: dict[str, Any] = {
        "current_evidence_manifest": evidence,
        "reviewed_tool_results_count": old_count + len(results),
    }
    execution_todos = {
        str(key): list(value) for key, value in (state.get("execution_todos") or {}).items() if isinstance(value, list)
    }
    todo_updates = [
        result for _, result in executed if result.get("tool_name") == "todo_write" and result.get("success", False)
    ]
    if todo_updates:
        latest = normalize_todos((todo_updates[-1].get("tool_input") or {}).get("todos") or [])
        if latest:
            parent_todo_id = str(current.get("id") or "")
            execution_todos[parent_todo_id] = latest
            update["execution_todos"] = execution_todos
    if not submission_indexes:
        update["current_todo_checkpoint"] = build_checkpoint(
            plan_id=str(state.get("plan_id") or ""),
            todo=todos[index],
            index=index,
            evidence=evidence,
            review_feedback=str(state.get("review_feedback") or ""),
            submission=history[-1] if history else None,
        )
        return executed, update

    review_attempt = int(state.get("review_retry_count", 0)) + 1
    primary_position = submission_indexes[0]
    _, primary_result = executed[primary_position]

    if current_status not in TODO_ACTIVE_STATUSES:
        error = f"Error: current todo cannot be submitted from status '{current_status}'."
        rejected: list[tuple[ToolMessage, dict[str, Any]]] = []
        for position, (message, result) in enumerate(executed):
            if position in submission_indexes:
                result = {**result, "success": False, "output": error}
                message = ToolMessage(content=error, tool_call_id=result.get("tool_call_id", ""))
            rejected.append((message, result))
        return rejected, update

    submitted_args = primary_result.get("tool_input") or {}
    expected_id = expected_submission_id(
        str(state.get("plan_id") or ""),
        str(current.get("id") or ""),
        review_attempt,
    )
    stale_fields = {
        "plan_id": (submitted_args.get("plan_id"), str(state.get("plan_id") or "")),
        "todo_id": (submitted_args.get("todo_id"), str(current.get("id") or "")),
        "review_attempt": (submitted_args.get("review_attempt"), review_attempt),
        "submission_id": (submitted_args.get("submission_id"), expected_id),
    }
    mismatched = [
        key
        for key, (provided, expected) in stale_fields.items()
        if provided not in ("", 0, None) and str(provided) != str(expected)
    ]
    if mismatched:
        error = f"Error: stale complete_current_todo fields: {', '.join(mismatched)}."
        rejected = []
        for position, (message, result) in enumerate(executed):
            if position in submission_indexes:
                result = {**result, "success": False, "output": error}
                message = ToolMessage(content=error, tool_call_id=result.get("tool_call_id", ""))
            rejected.append((message, result))
        return rejected, update

    current_execution_todos = execution_todos.get(str(current.get("id") or ""), [])
    if not current_execution_todos or any(item.get("status") != "completed" for item in current_execution_todos):
        error = "Error: complete the current Planner todo's Executor L2 checklist with todo_write before submitting."
        rejected = []
        for position, (message, result) in enumerate(executed):
            if position in submission_indexes:
                result = {**result, "success": False, "output": error}
                message = ToolMessage(content=error, tool_call_id=result.get("tool_call_id", ""))
            rejected.append((message, result))
        return rejected, update

    submission = make_submission(
        plan_id=str(state.get("plan_id") or ""),
        todo=current,
        review_attempt=review_attempt,
        tool_input=primary_result.get("tool_input") or {},
        evidence=evidence,
    )
    duplicate = next(
        (item for item in history if item.get("submission_id") == submission["submission_id"]),
        None,
    )
    if duplicate is None:
        history.append(submission)
    else:
        submission = duplicate
    submissions[str(current.get("id") or "")] = history
    current["status"] = TODO_STATUS_AWAITING_REVIEW
    current["submission_id"] = submission["submission_id"]
    current["review_attempt"] = review_attempt
    todos[index] = current
    logger.info(
        "Harness transition plan=%s todo=%s attempt=%d in_progress_or_revision->awaiting_review submission=%s",
        state.get("plan_id", ""),
        current.get("id", ""),
        review_attempt,
        submission["submission_id"],
    )
    update.update(
        {
            "plan_todos": todos,
            "todo_submissions": submissions,
            "current_todo_checkpoint": build_checkpoint(
                plan_id=str(state.get("plan_id") or ""),
                todo=current,
                index=index,
                evidence=evidence,
                last_submission_id=submission["submission_id"],
                submission=submission,
            ),
        }
    )
    for position in submission_indexes[1:]:
        message, result = executed[position]
        error = "Error: only one complete_current_todo call is allowed per submission."
        executed[position] = (
            ToolMessage(content=error, tool_call_id=result.get("tool_call_id", "")),
            {**result, "success": False, "output": error},
        )
    await dispatch(
        CUSTOM_EVENT_TODO_STATUS,
        {
            "schema_version": HARNESS_STATE_SCHEMA_VERSION,
            "plan_id": state.get("plan_id", ""),
            "todo_id": current.get("id", ""),
            "status": TODO_STATUS_AWAITING_REVIEW,
            "submission_id": submission["submission_id"],
            "review_attempt": review_attempt,
        },
    )
    return executed, update
