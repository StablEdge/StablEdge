"""In-memory :class:`TextInferenceIdempotencyRepository` for the Me core.

Retry-safe claims only need to survive for the retry window of one client
against one process; a restarted core has no in-flight upstream calls, so
losing the table on restart is correct. Expired claims are replaced.
"""

from __future__ import annotations

import asyncio
import uuid
from dataclasses import replace
from datetime import datetime, timezone
from typing import Any

from stabledge_mh.config.text_inference_idempotency_constants import (
    TEXT_INFERENCE_IDEMPOTENCY_STATUS_COMPLETED,
    TEXT_INFERENCE_IDEMPOTENCY_STATUS_FAILED,
    TEXT_INFERENCE_IDEMPOTENCY_STATUS_PROCESSING,
    TEXT_INFERENCE_IDEMPOTENCY_STATUS_STREAM_COMPLETED,
    TEXT_INFERENCE_IDEMPOTENCY_STATUS_STREAM_INTERRUPTED,
)
from stabledge_mh.domain.models.text_inference_idempotency import (
    TextInferenceIdempotencyClaim,
    TextInferenceIdempotencyRecord,
    TextInferenceIdempotencyScope,
)


class InMemoryTextInferenceIdempotencyRepository:
    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._by_uuid: dict[str, TextInferenceIdempotencyRecord] = {}
        self._by_scope: dict[str, str] = {}

    async def claim(
        self,
        *,
        scope: TextInferenceIdempotencyScope,
        scope_hash: str,
        idempotency_key_hash: str,
        payload_fingerprint: str,
        stream: bool,
        trace_id: str,
        request_id: str,
        expires_at: datetime,
    ) -> TextInferenceIdempotencyClaim:
        now = datetime.now(timezone.utc)
        async with self._lock:
            self._drop_expired(now)
            existing_uuid = self._by_scope.get(scope_hash)
            if existing_uuid is not None:
                return TextInferenceIdempotencyClaim(
                    record=self._by_uuid[existing_uuid], created=False
                )
            record = TextInferenceIdempotencyRecord(
                uuid=f"lti-{uuid.uuid4().hex}",
                scope_hash=scope_hash,
                caller_service=scope.caller_service,
                company_uuid=scope.company_uuid,
                endpoint=scope.endpoint,
                idempotency_key_hash=idempotency_key_hash,
                payload_fingerprint=payload_fingerprint,
                stream=stream,
                status=TEXT_INFERENCE_IDEMPOTENCY_STATUS_PROCESSING,
                original_trace_id=trace_id,
                original_request_id=request_id,
                response_body=None,
                provider_dispatched=None,
                usage_recorded=False,
                error_code=None,
                error_message=None,
                expires_at=expires_at,
                gmt_create=now,
                gmt_modified=now,
            )
            self._by_uuid[record.uuid] = record
            self._by_scope[scope_hash] = record.uuid
            return TextInferenceIdempotencyClaim(record=record, created=True)

    async def complete_sync(
        self, record_uuid: str, *, response_body: dict[str, Any]
    ) -> TextInferenceIdempotencyRecord:
        return await self._transition(
            record_uuid,
            status=TEXT_INFERENCE_IDEMPOTENCY_STATUS_COMPLETED,
            response_body=dict(response_body),
            provider_dispatched=True,
            usage_recorded=True,
        )

    async def complete_stream(
        self,
        record_uuid: str,
        *,
        interrupted: bool,
        error_code: str | None = None,
        error_message: str | None = None,
    ) -> TextInferenceIdempotencyRecord:
        return await self._transition(
            record_uuid,
            status=(
                TEXT_INFERENCE_IDEMPOTENCY_STATUS_STREAM_INTERRUPTED
                if interrupted
                else TEXT_INFERENCE_IDEMPOTENCY_STATUS_STREAM_COMPLETED
            ),
            provider_dispatched=True,
            usage_recorded=not interrupted,
            error_code=error_code,
            error_message=error_message,
        )

    async def fail(
        self, record_uuid: str, *, error_code: str | None, error_message: str
    ) -> TextInferenceIdempotencyRecord:
        return await self._transition(
            record_uuid,
            status=TEXT_INFERENCE_IDEMPOTENCY_STATUS_FAILED,
            provider_dispatched=None,
            usage_recorded=False,
            error_code=error_code,
            error_message=error_message,
        )

    async def _transition(self, record_uuid: str, **changes: Any) -> TextInferenceIdempotencyRecord:
        async with self._lock:
            record = self._by_uuid.get(record_uuid)
            if record is None:
                raise ValueError(f"text idempotency record not found: {record_uuid}")
            if record.status != TEXT_INFERENCE_IDEMPOTENCY_STATUS_PROCESSING:
                raise ValueError(
                    "text idempotency transition requires processing status "
                    f"(uuid={record.uuid}, status={record.status})"
                )
            updated = replace(record, gmt_modified=datetime.now(timezone.utc), **changes)
            self._by_uuid[record_uuid] = updated
            return updated

    def _drop_expired(self, now: datetime) -> None:
        expired = [key for key, record in self._by_uuid.items() if record.expires_at <= now]
        for key in expired:
            record = self._by_uuid.pop(key)
            if self._by_scope.get(record.scope_hash) == key:
                del self._by_scope[record.scope_hash]


__all__ = ["InMemoryTextInferenceIdempotencyRepository"]
