"""Typed Sidecar ↔ Host contracts for agent artifact records."""

from __future__ import annotations

from pydantic import BaseModel


class ArtifactRecordRequest(BaseModel):
    idempotency_key: str
    thread_id: str
    turn_id: str
    stream_id: str | None
    tool_call_id: str | None
    path: str
    title: str
    description: str
    source: str
    primary: bool


class ArtifactRecord(BaseModel):
    id: str
    idempotency_key: str
    workspace_uuid: str | None = None
    thread_id: str
    turn_id: str
    stream_id: str | None
    tool_call_id: str | None
    file_name: str
    stored_path: str
    file_size: int
    mime_type: str
    title: str
    description: str
    source: str
    primary: bool
    created_at: int
