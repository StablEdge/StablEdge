"""Bounded Hook event builders from trusted Agent state."""

from __future__ import annotations

from collections.abc import Mapping, Sequence

from app.agent.constants import TODO_STATUS_COMPLETED_UNVERIFIED
from app.agent.nodes.plugin_guard import PLUGIN_GUARD_BLOCKED
from app.hooks.contracts import (
    HOOK_TEXT_MAX_CHARS,
    HookEvent,
    HookEventKind,
    HookToolResult,
)
from app.primitives.messages import HumanMessage

TERMINAL_REASON_MODEL_RECOVERY_FAILED = "model_recovery_failed"
TERMINAL_REASON_MAX_ITERATIONS = "max_iterations"
TERMINAL_REASON_HARNESS_UNVERIFIED = "harness_unverified"
TERMINAL_REASON_PLUGIN_GUARD_BLOCKED = "plugin_guard_blocked"
TERMINAL_REASON_COMPLETED = "completed"


def _text(value: object) -> str:
    if isinstance(value, str):
        return " ".join(value.split())[:HOOK_TEXT_MAX_CHARS]
    return ""


def _terminal_reason(state: Mapping[str, object]) -> str:
    if state.get("recoverable_model_failure"):
        return TERMINAL_REASON_MODEL_RECOVERY_FAILED
    maximum = int(state.get("max_iterations") or 0)
    iteration = int(state.get("iteration") or 0)
    if maximum > 0 and iteration >= maximum:
        return TERMINAL_REASON_MAX_ITERATIONS
    todos = state.get("plan_todos")
    if (
        state.get("harness")
        and isinstance(todos, Sequence)
        and any(isinstance(todo, Mapping) and todo.get("status") == TODO_STATUS_COMPLETED_UNVERIFIED for todo in todos)
    ):
        return TERMINAL_REASON_HARNESS_UNVERIFIED
    if state.get("plugin_guard_status") == PLUGIN_GUARD_BLOCKED:
        return TERMINAL_REASON_PLUGIN_GUARD_BLOCKED
    return TERMINAL_REASON_COMPLETED


def build_bootstrap_event(thread_id: str) -> HookEvent:
    return HookEvent(
        kind=HookEventKind.AGENT_BOOTSTRAP,
        thread_id=thread_id,
    )


def build_session_finalized_event(
    state: Mapping[str, object],
    thread_id: str,
) -> HookEvent:
    messages = state.get("messages")
    user_messages: tuple[str, ...] = ()
    if isinstance(messages, Sequence):
        for message in reversed(messages):
            if not isinstance(message, HumanMessage):
                continue
            text = _text(message.content)
            if text and not text.startswith("[系统"):
                user_messages = (text,)
            break
    raw_results = state.get("tool_results")
    tool_results = (
        tuple(
            HookToolResult(
                tool_name=str(result.get("tool_name") or "unknown")[:120],
                output=_text(result.get("output")),
                success=bool(result.get("success")),
            )
            for result in raw_results[-48:]
            if isinstance(result, Mapping)
        )
        if isinstance(raw_results, Sequence)
        else ()
    )
    return HookEvent(
        kind=HookEventKind.SESSION_FINALIZED,
        thread_id=thread_id,
        user_messages=user_messages,
        tool_results=tool_results,
        terminal_reason=_terminal_reason(state),
    )
