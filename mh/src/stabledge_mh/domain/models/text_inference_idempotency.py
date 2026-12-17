"""Domain records for retry-safe text inference."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any


@dataclass(frozen=True, slots=True)
class TextInferenceIdempotencyScope:
    caller_service: str
    company_uuid: str | None
    endpoint: str
    idempotency_key: str


@dataclass(frozen=True, slots=True)
class TextInferenceIdempotencyRecord:
    uuid: str
    scope_hash: str
    caller_service: str
    company_uuid: str | None
    endpoint: str
    idempotency_key_hash: str
    payload_fingerprint: str
    stream: bool
    status: str
    original_trace_id: str
    original_request_id: str
    response_body: dict[str, Any] | None
    provider_dispatched: bool | None
    usage_recorded: bool
    error_code: str | None
    error_message: str | None
    expires_at: datetime
    gmt_create: datetime
    gmt_modified: datetime


@dataclass(frozen=True, slots=True)
class TextInferenceIdempotencyClaim:
    record: TextInferenceIdempotencyRecord
    created: bool
