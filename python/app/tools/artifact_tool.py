"""Artifact reporting tool.

Agents use this tool to explicitly mark the files that matter to the user:
generated deliverables, modified OFFICE documents, screenshots, or files found
during a search.  It replaces the old UI behavior that inferred output cards
from low-level file writes.
"""

from __future__ import annotations

import logging
from pathlib import PurePath
from typing import Any, Literal
from uuid import uuid4

from pydantic import BaseModel, Field

from app.config import config
from app.logging_redaction import log_digest
from app.primitives.tools import StructuredTool
from app.runtime.context import (
    current_stream_id,
    current_thread_id,
    current_tool_call_id,
    current_turn_id,
)
from app.security_proxy import RustSecurityProxy
from app.tools.artifact_constants import (
    ARTIFACT_CODE_PATH_IS_DIRECTORY,
    ARTIFACT_CODE_PATH_NEEDS_APPROVAL,
    ARTIFACT_CODE_PATH_NOT_FOUND,
    ARTIFACT_DECISION_ASK,
    ARTIFACT_DECISION_DENY,
    ARTIFACT_DIR_CANDIDATE_LIMIT,
    ARTIFACT_IDEMPOTENCY_SEPARATOR,
    ARTIFACT_LOG_EVENT,
    ARTIFACT_MSG_DENIED,
    ARTIFACT_MSG_HOST_FAILED,
    ARTIFACT_MSG_IS_DIRECTORY,
    ARTIFACT_MSG_NEEDS_APPROVAL,
    ARTIFACT_MSG_NOT_FOUND,
    ARTIFACT_MSG_PATH_REQUIRED,
    ARTIFACT_MSG_RECORDED,
    ARTIFACT_NO_CONTEXT_PREFIX,
    ARTIFACT_REPORT_TOOL_NAME,
)
from app.tools.artifact_contracts import ArtifactRecord, ArtifactRecordRequest
from app.tools.artifact_host_errors import HostError, directory_candidates_hint, host_error_from_exception
from app.tools.file_ops import append_agent_output

logger = logging.getLogger(__name__)

ArtifactSource = Literal["generated", "found", "modified", "reference"]


class ArtifactReportInput(BaseModel):
    path: str = Field(
        description="Local file path to show the user. Absolute, or relative and resolvable in this session."
    )
    title: str | None = Field(default=None, description="Artifact card title; defaults to the file name when empty.")
    description: str | None = Field(
        default=None, description="One sentence on why this is a core artifact of this turn."
    )
    source: ArtifactSource = Field(
        default="generated",
        description="Artifact source: generated=created this turn, found=found this turn, modified=changed this turn, reference=important reference file.",
    )
    primary: bool = Field(default=True, description="Whether this is a primary artifact of this turn.")


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


async def _resolve_path(path: str, thread_id: str | None) -> tuple[str, str | None]:
    try:
        classified = await _proxy().path_classify(path, thread_id=thread_id)
        return str(classified.get("resolved_path") or path), str(classified.get("decision") or "")
    except Exception:
        return path, None


async def _directory_listing(path: str, thread_id: str | None) -> dict[str, Any] | None:
    """只列一层；失败或被拒时返回 None，目录提示照常给出。"""
    try:
        return await _proxy().file_list_bounded(
            path, recursive=False, thread_id=thread_id, max_entries=ARTIFACT_DIR_CANDIDATE_LIMIT
        )
    except Exception as exc:
        logger.info("artifact directory listing failed error_type=%s", type(exc).__name__)
        return None


async def _host_failure_message(error: HostError, raw_path: str, resolved_path: str, thread_id: str | None) -> str:
    if error.code == ARTIFACT_CODE_PATH_NOT_FOUND:
        return ARTIFACT_MSG_NOT_FOUND.format(code=error.code, path=raw_path)
    if error.code == ARTIFACT_CODE_PATH_IS_DIRECTORY:
        head = ARTIFACT_MSG_IS_DIRECTORY.format(code=error.code, path=raw_path)
        return f"{head}{directory_candidates_hint(await _directory_listing(resolved_path, thread_id))}"
    return ARTIFACT_MSG_HOST_FAILED.format(
        code=error.code, message=error.message, retryable=str(error.retryable).lower()
    )


def _log_failure(error: HostError, resolved_path: str, context: dict[str, bool]) -> None:
    logger.warning(
        "%s code=%s status=%s message=%s path=%s",
        ARTIFACT_LOG_EVENT,
        error.code,
        error.status,
        error.log_message(),
        log_digest(resolved_path),
        extra={
            "event": ARTIFACT_LOG_EVENT,
            "code": error.code,
            "status": error.status,
            "retryable": error.retryable,
            "path_length": len(resolved_path),
            "path_suffix": PurePath(resolved_path).suffix.lower(),
            "path_digest": log_digest(resolved_path),
            **context,
        },
    )


def _idempotency_key(stream_id: str | None, tool_call_id: str | None) -> str:
    if stream_id and tool_call_id:
        return ARTIFACT_IDEMPOTENCY_SEPARATOR.join((stream_id, tool_call_id))
    return ARTIFACT_IDEMPOTENCY_SEPARATOR.join((ARTIFACT_NO_CONTEXT_PREFIX, uuid4().hex))


async def _artifact_report(
    path: str,
    title: str | None = None,
    description: str | None = None,
    source: ArtifactSource = "generated",
    primary: bool = True,
) -> str:
    """Register a user-visible file artifact for the current agent turn."""
    raw_path = (path or "").strip()
    if not raw_path:
        return ARTIFACT_MSG_PATH_REQUIRED

    thread_id = current_thread_id.get()
    turn_id = current_turn_id.get()
    stream_id = current_stream_id.get()
    tool_call_id = current_tool_call_id.get()
    resolved_path, decision = await _resolve_path(raw_path, thread_id)

    if decision == ARTIFACT_DECISION_DENY:
        return ARTIFACT_MSG_DENIED.format(path=raw_path)
    if decision == ARTIFACT_DECISION_ASK:
        return ARTIFACT_MSG_NEEDS_APPROVAL.format(code=ARTIFACT_CODE_PATH_NEEDS_APPROVAL, path=raw_path)

    request = ArtifactRecordRequest(
        idempotency_key=_idempotency_key(stream_id, tool_call_id),
        thread_id=thread_id or "",
        turn_id=turn_id or "",
        stream_id=stream_id,
        tool_call_id=tool_call_id,
        path=resolved_path,
        title=(title or "").strip(),
        description=(description or "").strip(),
        source=source,
        primary=bool(primary),
    )
    try:
        record = await _proxy().artifact_record(request)
        if not isinstance(record, ArtifactRecord):
            raise TypeError("Host returned a non-record artifact response")
        append_agent_output(record.model_dump(mode="json"))
    except Exception as exc:
        error = host_error_from_exception(exc)
        context = {
            "has_thread_id": bool(thread_id),
            "has_turn_id": bool(turn_id),
            "has_stream_id": bool(stream_id),
            "has_tool_call_id": bool(tool_call_id),
        }
        _log_failure(error, resolved_path, context)
        return await _host_failure_message(error, raw_path, resolved_path, thread_id)

    label = title.strip() if title else record.file_name
    return ARTIFACT_MSG_RECORDED.format(label=label, stored_path=record.stored_path)


artifact_report = StructuredTool.from_function(
    coroutine=_artifact_report,
    name=ARTIFACT_REPORT_TOOL_NAME,
    description=(
        "Register a core file artifact the user can see. Call it after you create, modify or find a file the user wants to see. "
        "This tool creates no file; it only shows an existing file as an artifact card in the chat."
    ),
    args_schema=ArtifactReportInput,
)


ALL_ARTIFACT_TOOLS = [artifact_report]
