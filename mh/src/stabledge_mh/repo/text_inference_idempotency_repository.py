"""Persistence contract for text-inference idempotency claims."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Protocol

from stabledge_mh.domain.models.text_inference_idempotency import (
    TextInferenceIdempotencyClaim,
    TextInferenceIdempotencyRecord,
    TextInferenceIdempotencyScope,
)


class TextInferenceIdempotencyRepository(Protocol):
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
    ) -> TextInferenceIdempotencyClaim: ...

    async def complete_sync(
        self,
        record_uuid: str,
        *,
        response_body: dict[str, Any],
    ) -> TextInferenceIdempotencyRecord: ...

    async def complete_stream(
        self,
        record_uuid: str,
        *,
        interrupted: bool,
        error_code: str | None = None,
        error_message: str | None = None,
    ) -> TextInferenceIdempotencyRecord: ...

    async def fail(
        self,
        record_uuid: str,
        *,
        error_code: str | None,
        error_message: str,
    ) -> TextInferenceIdempotencyRecord: ...
