"""Versioned Harness state transitions and trusted evidence projection."""

from __future__ import annotations

import hashlib
import json
import re
import time
from collections.abc import Iterable
from copy import deepcopy
from typing import Any

from app.agent.constants import (
    HARNESS_STATE_SCHEMA_VERSION,
    TODO_STATUS_AWAITING_REVIEW,
    TODO_STATUS_COMPLETED,
    TODO_STATUS_COMPLETED_UNVERIFIED,
    TODO_STATUS_IN_PROGRESS,
    TODO_STATUS_PENDING,
    TODO_STATUS_REVISION_REQUIRED,
)
from app.tools.todo_tool import normalize_todos

EVIDENCE_SCHEMA_VERSION = 1
SUBMISSION_SCHEMA_VERSION = 1
HARNESS_RESUME_SCHEMA_VERSION = 2
EVIDENCE_MAX_ITEMS_PER_FIELD = 50
EVIDENCE_TEXT_MAX_CHARS = 500
HARNESS_RESUME_MAX_JSON_CHARS = 512_000
_SECRET_RE = re.compile(
    r"(?i)([\w-]*(?:api[_-]?key|token|password|passwd|secret|authorization)[\w-]*)"
    r"\s*[:=]\s*(?:bearer\s+)?[^\s,;]+"
)
_FILE_TOOLS = frozenset({"file_create", "file_modify", "write", "edit", "apply_patch"})
_COMMAND_TOOLS = frozenset({"shell_execute", "run_command", "terminal"})
_TEST_MARKERS = ("pytest", "vitest", "jest", "npm test", "cargo test", "go test", "ruff", "eslint", "typecheck")


def _strings(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [str(item).strip() for item in value if str(item).strip()]


def normalize_todo(todo: Any, index: int) -> dict[str, Any]:
    """Migrate legacy todo payloads into the v2 contract."""
    raw = todo if isinstance(todo, dict) else {"content": str(todo)}
    status = str(raw.get("status") or TODO_STATUS_PENDING)
    if raw.get("forced_pass") or status == "forced_pass":
        status = TODO_STATUS_COMPLETED_UNVERIFIED
    allowed = {
        TODO_STATUS_PENDING,
        TODO_STATUS_IN_PROGRESS,
        TODO_STATUS_AWAITING_REVIEW,
        TODO_STATUS_REVISION_REQUIRED,
        TODO_STATUS_COMPLETED,
        TODO_STATUS_COMPLETED_UNVERIFIED,
    }
    if status not in allowed:
        status = TODO_STATUS_PENDING
    return {
        **raw,
        "schema_version": HARNESS_STATE_SCHEMA_VERSION,
        "id": str(raw.get("id") or f"todo-{index + 1}"),
        "content": str(raw.get("content") or raw.get("title") or "").strip(),
        "status": status,
        "acceptance_criteria": _strings(raw.get("acceptance_criteria")),
        "expected_artifacts": _strings(raw.get("expected_artifacts")),
        "verification": _strings(raw.get("verification")),
    }


def normalize_plan_todos(todos: Any) -> list[dict[str, Any]]:
    if not isinstance(todos, list):
        return []
    normalized = [normalize_todo(todo, index) for index, todo in enumerate(todos)]
    return [todo for todo in normalized if todo["content"]]


def normalize_execution_todos(value: Any) -> dict[str, list[dict[str, str]]]:
    """Normalize L2 Executor checklists keyed by their Planner L1 todo id."""
    if not isinstance(value, dict):
        return {}
    result: dict[str, list[dict[str, str]]] = {}
    for raw_parent_id, raw_todos in list(value.items())[:100]:
        parent_id = str(raw_parent_id or "").strip()
        if not parent_id or not isinstance(raw_todos, list):
            continue
        todos = normalize_todos(raw_todos[:50])
        if todos:
            result[parent_id] = todos
    return result


def build_resume_snapshot(
    state: dict[str, Any],
    *,
    thread_id: str,
    revision: int = 0,
    lifecycle: str = "active",
) -> dict[str, Any]:
    """Project AgentState into the bounded, durable Harness truth source."""
    todos = normalize_plan_todos(state.get("plan_todos"))
    index = max(0, int(state.get("current_todo_index") or 0))
    checkpoint = state.get("current_todo_checkpoint")
    evidence = state.get("current_evidence_manifest")
    return {
        "schema_version": HARNESS_RESUME_SCHEMA_VERSION,
        "harness_schema_version": int(state.get("harness_schema_version") or HARNESS_STATE_SCHEMA_VERSION),
        "thread_id": str(thread_id),
        "plan_id": str(state.get("plan_id") or ""),
        "revision": max(0, int(revision)),
        "lifecycle": lifecycle if lifecycle in {"active", "completed", "abandoned"} else "active",
        "plan_todos": todos,
        "execution_todos": normalize_execution_todos(state.get("execution_todos")),
        "task_brief": _safe_text(state.get("task_brief"), 32_000),
        "current_todo_index": min(index, len(todos)),
        "review_feedback": _safe_text(state.get("review_feedback"), 4_000),
        "review_retry_count": max(0, int(state.get("review_retry_count") or 0)),
        "reviewed_tool_results_count": max(0, int(state.get("reviewed_tool_results_count") or 0)),
        "current_todo_checkpoint": deepcopy(checkpoint) if isinstance(checkpoint, dict) else None,
        "current_evidence_manifest": deepcopy(evidence) if isinstance(evidence, dict) else None,
        "todo_submissions": _bounded_record_lists(state.get("todo_submissions")),
        "review_history": _bounded_record_lists(state.get("review_history")),
        "cache_epoch": max(1, int(state.get("cache_epoch") or 1)),
        "structure_fingerprint": _safe_text(state.get("structure_fingerprint"), 256),
        "scope_fingerprint": _safe_text(state.get("scope_fingerprint"), 256),
        "updated_at": time.time(),
    }


def normalize_resume_snapshot(
    value: Any,
    *,
    expected_thread_id: str = "",
    expected_plan_id: str = "",
) -> dict[str, Any]:
    """Strictly validate and migrate a persisted resume snapshot."""
    if not isinstance(value, dict):
        raise ValueError("Harness resume snapshot must be an object")
    version = int(value.get("schema_version") or 0)
    if version not in {1, HARNESS_RESUME_SCHEMA_VERSION}:
        raise ValueError(f"Unsupported Harness resume schema version: {version}")
    thread_id = str(value.get("thread_id") or "")
    plan_id = str(value.get("plan_id") or "")
    if not thread_id or not plan_id:
        raise ValueError("Harness resume snapshot is missing thread_id or plan_id")
    if expected_thread_id and thread_id != expected_thread_id:
        raise ValueError("Harness resume snapshot thread_id mismatch")
    if expected_plan_id and plan_id != expected_plan_id:
        raise ValueError("Harness resume snapshot plan_id mismatch")
    lifecycle = str(value.get("lifecycle") or "active")
    if lifecycle not in {"active", "completed", "abandoned"}:
        raise ValueError(f"Invalid Harness lifecycle: {lifecycle}")
    todos = normalize_plan_todos(value.get("plan_todos"))
    if not todos:
        raise ValueError("Harness resume snapshot has no todos")
    index = int(value.get("current_todo_index") or 0)
    if index < 0 or index > len(todos):
        raise ValueError("Harness resume current_todo_index is out of range")
    normalized = build_resume_snapshot(
        {
            **value,
            "plan_todos": todos,
            "current_todo_index": index,
        },
        thread_id=thread_id,
        revision=max(0, int(value.get("revision") or 0)),
        lifecycle=lifecycle,
    )
    normalized["updated_at"] = float(value.get("updated_at") or normalized["updated_at"])
    return normalized


def resume_state_update(snapshot: dict[str, Any]) -> dict[str, Any]:
    """Return the AgentState subset restored from an authoritative snapshot."""
    normalized = normalize_resume_snapshot(snapshot)
    return {
        "harness": True,
        "harness_resumed": True,
        "harness_revision": normalized["revision"],
        "harness_schema_version": normalized["harness_schema_version"],
        "plan_id": normalized["plan_id"],
        "plan_todos": normalized["plan_todos"],
        "execution_todos": normalized["execution_todos"],
        "task_brief": normalized["task_brief"],
        "current_todo_index": normalized["current_todo_index"],
        "review_feedback": normalized["review_feedback"],
        "review_retry_count": normalized["review_retry_count"],
        "reviewed_tool_results_count": normalized["reviewed_tool_results_count"],
        "current_todo_checkpoint": normalized["current_todo_checkpoint"],
        "current_evidence_manifest": normalized["current_evidence_manifest"],
        "todo_submissions": normalized["todo_submissions"],
        "review_history": normalized["review_history"],
        "cache_epoch": normalized["cache_epoch"],
        "structure_fingerprint": normalized["structure_fingerprint"],
        "scope_fingerprint": normalized["scope_fingerprint"],
    }


def resume_message_text(snapshot: dict[str, Any]) -> str:
    """续跑交给 Executor 的确定性说明（foot 的 ``harness``）；说明书与进度在 head。"""
    normalized = normalize_resume_snapshot(snapshot)
    index = int(normalized["current_todo_index"])
    todos = normalized["plan_todos"]
    current = todos[index] if index < len(todos) else {}
    checkpoint = normalized.get("current_todo_checkpoint") or {}
    payload = {
        "plan_id": normalized["plan_id"],
        "revision": normalized["revision"],
        "todo_index": index,
        "todo_id": current.get("id", ""),
        "todo_status": current.get("status", ""),
        "execution_todos": normalized["execution_todos"].get(str(current.get("id") or ""), []),
        "checkpoint": checkpoint,
    }
    return (
        "This is the same Complex task restored from the backend's authoritative snapshot. "
        "Do not re-plan, skip todos, or assume operations during the interruption succeeded. "
        "Check files and external state first, then continue the current todo. "
        "After the self-check, you must still call complete_current_todo.\n"
        + json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    )


def _bounded_record_lists(value: Any) -> dict[str, list[dict[str, Any]]]:
    if not isinstance(value, dict):
        return {}
    result: dict[str, list[dict[str, Any]]] = {}
    for raw_key, raw_items in list(value.items())[:100]:
        if not isinstance(raw_items, list):
            continue
        key = _safe_text(raw_key, 160)
        result[key] = [deepcopy(item) for item in raw_items[-50:] if isinstance(item, dict)]
    return result


def empty_evidence(todo_id: str, cursor: int) -> dict[str, Any]:
    return {
        "schema_version": EVIDENCE_SCHEMA_VERSION,
        "todo_id": todo_id,
        "cursor_start": cursor,
        "cursor_end": cursor,
        "files_changed": [],
        "artifacts_created": [],
        "commands_run": [],
        "tests": [],
        "tool_failures": [],
    }


def build_checkpoint(
    *,
    plan_id: str,
    todo: dict[str, Any],
    index: int,
    evidence: dict[str, Any],
    review_feedback: str = "",
    last_submission_id: str = "",
    submission: dict[str, Any] | None = None,
) -> dict[str, Any]:
    submission = submission or {}
    submission_evidence = submission.get("evidence")
    recovery_evidence = deepcopy(submission_evidence if isinstance(submission_evidence, dict) else evidence)
    if isinstance(submission_evidence, dict) and int(evidence.get("cursor_start") or 0) >= int(
        submission_evidence.get("cursor_end") or 0
    ):
        for field in (
            "files_changed",
            "artifacts_created",
            "commands_run",
            "tests",
            "tool_failures",
        ):
            recovery_evidence[field] = [
                *recovery_evidence.get(field, []),
                *evidence.get(field, []),
            ][-EVIDENCE_MAX_ITEMS_PER_FIELD:]
    files_changed = [
        str(item.get("path") or "") for item in recovery_evidence.get("files_changed", []) if item.get("path")
    ]
    artifacts = [
        str(item.get("path") or "") for item in recovery_evidence.get("artifacts_created", []) if item.get("path")
    ]
    commands = [
        str(item.get("command_preview") or "")
        for item in recovery_evidence.get("commands_run", [])
        if item.get("command_preview")
    ]
    return {
        "schema_version": HARNESS_STATE_SCHEMA_VERSION,
        "plan_id": plan_id,
        "todo_id": str(todo.get("id") or ""),
        "index": index,
        "content": str(todo.get("content") or ""),
        "status": str(todo.get("status") or TODO_STATUS_PENDING),
        "acceptance_criteria": _strings(todo.get("acceptance_criteria")),
        "expected_artifacts": _strings(todo.get("expected_artifacts")),
        "verification": _strings(todo.get("verification")),
        "evidence": deepcopy(evidence),
        "completed_actions": commands + files_changed,
        "pending_actions": [review_feedback] if review_feedback else [],
        "modified_files": files_changed,
        "artifacts": artifacts,
        "verification_results": deepcopy(recovery_evidence.get("tests", [])),
        "unresolved_issues": _strings(submission.get("remaining_issues")),
        "evidence_cursor": int(evidence.get("cursor_end") or 0),
        "last_submission_id": last_submission_id,
        "review_feedback": review_feedback,
    }


def _safe_text(value: Any, limit: int = EVIDENCE_TEXT_MAX_CHARS) -> str:
    text = str(value or "")
    text = _SECRET_RE.sub(r"\1=[REDACTED]", text)
    return text[:limit] + ("…[truncated]" if len(text) > limit else "")


def _path_from_input(tool_input: dict[str, Any]) -> str:
    for key in ("path", "file_path", "target", "output_path", "destination"):
        value = tool_input.get(key)
        if isinstance(value, str) and value.strip():
            return _safe_text(value.strip(), 320)
    return ""


def _append_bounded(items: list[dict[str, Any]], value: dict[str, Any]) -> None:
    items.append(value)
    if len(items) > EVIDENCE_MAX_ITEMS_PER_FIELD:
        del items[: len(items) - EVIDENCE_MAX_ITEMS_PER_FIELD]


def append_tool_evidence(
    manifest: dict[str, Any] | None,
    results: Iterable[dict[str, Any]],
    *,
    cursor_end: int,
) -> dict[str, Any]:
    """Project trusted Tool Node results into a bounded, redacted L2 manifest."""
    evidence = deepcopy(manifest or empty_evidence("", 0))
    for result in results:
        name = str(result.get("tool_name") or "")
        if name == "complete_current_todo":
            continue
        tool_input = result.get("tool_input")
        tool_input = tool_input if isinstance(tool_input, dict) else {}
        success = bool(result.get("success"))
        common = {
            "tool_call_id": str(result.get("tool_call_id") or ""),
            "tool_name": name,
            "success": success,
            "duration_ms": int(result.get("duration_ms") or 0),
        }
        if not success:
            _append_bounded(
                evidence["tool_failures"],
                {**common, "error": _safe_text(result.get("output"))},
            )
            continue
        path = _path_from_input(tool_input)
        if path and name in _FILE_TOOLS:
            record = {**common, "path": path}
            _append_bounded(evidence["files_changed"], record)
            if name in {"file_create", "write"}:
                _append_bounded(evidence["artifacts_created"], record)
        if name in _COMMAND_TOOLS:
            command = _safe_text(tool_input.get("command") or tool_input.get("code") or tool_input.get("script_path"))
            record = {
                **common,
                "command_preview": command,
                "command_hash": hashlib.sha256(command.encode("utf-8")).hexdigest()[:16],
                "result": _safe_text(result.get("output")),
            }
            _append_bounded(evidence["commands_run"], record)
            if any(marker in command.lower() for marker in _TEST_MARKERS):
                _append_bounded(evidence["tests"], record)
    evidence["cursor_end"] = cursor_end
    return evidence


def expected_submission_id(plan_id: str, todo_id: str, review_attempt: int) -> str:
    raw = f"{plan_id}:{todo_id}:{review_attempt}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]


def make_submission(
    *,
    plan_id: str,
    todo: dict[str, Any],
    review_attempt: int,
    tool_input: dict[str, Any],
    evidence: dict[str, Any],
) -> dict[str, Any]:
    return {
        "schema_version": SUBMISSION_SCHEMA_VERSION,
        "submission_id": expected_submission_id(plan_id, str(todo.get("id") or ""), review_attempt),
        "plan_id": plan_id,
        "todo_id": str(todo.get("id") or ""),
        "review_attempt": review_attempt,
        "summary": _safe_text(tool_input.get("summary"), 2000),
        "remaining_issues": _strings(tool_input.get("remaining_issues")),
        "self_checks": _strings(tool_input.get("self_checks")),
        "evidence": deepcopy(evidence),
    }
