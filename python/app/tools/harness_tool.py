"""Executor-to-Reviewer submission tool for Agent Complex."""

from __future__ import annotations

import json

from app.primitives.tools import tool

HARNESS_COMPLETE_TOOL_NAME = "complete_current_todo"


@tool
async def complete_current_todo(
    summary: str,
    remaining_issues: list[str],
    self_checks: list[str],
    submission_id: str = "",
    plan_id: str = "",
    todo_id: str = "",
    review_attempt: int = 0,
) -> str:
    """Submit the current Complex todo for independent review.

    Call this only after completing the current todo and running all practical
    self-checks. This does not mark the todo completed: it atomically freezes
    trusted Tool Node evidence and moves the todo to awaiting_review. The
    Reviewer alone decides completed or revision_required.

    Args:
        summary: Concise description of work performed and artifact locations.
        remaining_issues: Known limitations or unresolved issues; use [] if none.
        self_checks: Checks actually performed, including commands and outcomes.
        submission_id: Optional stable id supplied by an aware client; normally blank.
        plan_id: Optional current plan id for stale-call detection.
        todo_id: Optional current todo id for stale-call detection.
        review_attempt: Optional current attempt for stale-call detection.
    """
    return json.dumps(
        {
            "accepted": True,
            "summary": summary,
            "remaining_issues": remaining_issues,
            "self_checks": self_checks,
            "submission_id": submission_id,
            "plan_id": plan_id,
            "todo_id": todo_id,
            "review_attempt": review_attempt,
        },
        ensure_ascii=False,
    )


ALL_HARNESS_TOOLS = [complete_current_todo]
