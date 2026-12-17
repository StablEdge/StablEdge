"""Retry-safety state machine for ``/v1/messages``."""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Mapping

from stabledge_mh.config.text_inference_idempotency_constants import (
    TEXT_INFERENCE_IDEMPOTENCY_STATUS_COMPLETED,
    TEXT_INFERENCE_IDEMPOTENCY_STATUS_FAILED,
    TEXT_INFERENCE_IDEMPOTENCY_STATUS_PROCESSING,
    TEXT_INFERENCE_IDEMPOTENCY_STATUS_STREAM_COMPLETED,
    TEXT_INFERENCE_IDEMPOTENCY_STATUS_STREAM_INTERRUPTED,
    TEXT_INFERENCE_IDEMPOTENCY_TTL_SECONDS,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.text_inference_idempotency_exception import (
    TextInferenceIdempotencyException,
)
from stabledge_mh.domain.models.request_principal import RequestPrincipal
from stabledge_mh.domain.models.text_inference_idempotency import (
    TextInferenceIdempotencyRecord,
    TextInferenceIdempotencyScope,
)
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.repo.text_inference_idempotency_repository import (
    TextInferenceIdempotencyRepository,
)

logger = get_logger("model_hub.text_idempotency")

_VISIBLE_ASCII = re.compile(r"^[\x21-\x7e]+$")


@dataclass(frozen=True, slots=True)
class TextInferenceIdempotencyDecision:
    record: TextInferenceIdempotencyRecord
    replay_response: dict[str, Any] | None = None

    @property
    def replayed(self) -> bool:
        return self.replay_response is not None


def validate_text_idempotency_key(raw: str, *, max_length: int) -> str:
    key = raw.strip()
    if not key:
        raise ValueError("Idempotency-Key must be non-empty when supplied")
    if len(key) > max_length:
        raise ValueError(f"Idempotency-Key exceeds maximum length of {max_length} characters")
    if not _VISIBLE_ASCII.fullmatch(key):
        raise ValueError("Idempotency-Key must contain visible ASCII characters without spaces")
    return key


class TextInferenceIdempotencyService:
    def __init__(
        self,
        repository: TextInferenceIdempotencyRepository,
        *,
        ttl_seconds: int = TEXT_INFERENCE_IDEMPOTENCY_TTL_SECONDS,
    ) -> None:
        self._repository = repository
        self._ttl_seconds = ttl_seconds

    async def claim(
        self,
        *,
        idempotency_key: str,
        endpoint: str,
        payload: Mapping[str, Any],
        stream: bool,
        principal: RequestPrincipal,
        trace_id: str,
        request_id: str,
        now_utc: datetime | None = None,
    ) -> TextInferenceIdempotencyDecision:
        now = now_utc or datetime.now(timezone.utc)
        caller_service = principal.service_id or "anonymous"
        scope = TextInferenceIdempotencyScope(
            caller_service=caller_service,
            company_uuid=principal.company_uuid,
            endpoint=endpoint,
            idempotency_key=idempotency_key,
        )
        scope_hash = _sha256_json(
            [
                scope.caller_service,
                scope.company_uuid or "",
                scope.endpoint,
                scope.idempotency_key,
            ]
        )
        key_hash = hashlib.sha256(idempotency_key.encode("utf-8")).hexdigest()
        payload_fingerprint = fingerprint_text_inference_payload(payload, stream=stream)
        claim = await self._repository.claim(
            scope=scope,
            scope_hash=scope_hash,
            idempotency_key_hash=key_hash,
            payload_fingerprint=payload_fingerprint,
            stream=stream,
            trace_id=trace_id,
            request_id=request_id,
            expires_at=now + timedelta(seconds=self._ttl_seconds),
        )
        record = claim.record
        logger.info(
            "idempotency claim endpoint=%s status=%s created=%s key_hash=%s "
            "payload_fingerprint=%s original_request_id=%s request_id=%s",
            endpoint,
            record.status,
            claim.created,
            key_hash[:16],
            payload_fingerprint,
            record.original_request_id,
            request_id,
        )
        if claim.created:
            return TextInferenceIdempotencyDecision(record=record)
        if record.payload_fingerprint != payload_fingerprint:
            self._raise(
                record,
                ErrorCodeEnum.IDEMPOTENCY_KEY_REUSED,
                "idempotency key was reused with a different request payload",
            )
        if now >= record.expires_at:
            self._raise(
                record,
                ErrorCodeEnum.IDEMPOTENCY_KEY_EXPIRED,
                "idempotency key replay window has expired; generate a new attempt",
            )
        if (
            record.status == TEXT_INFERENCE_IDEMPOTENCY_STATUS_COMPLETED
            and not record.stream
            and record.response_body is not None
        ):
            return TextInferenceIdempotencyDecision(
                record=record,
                replay_response=dict(record.response_body),
            )
        if record.status == TEXT_INFERENCE_IDEMPOTENCY_STATUS_PROCESSING:
            self._raise(
                record,
                ErrorCodeEnum.IDEMPOTENCY_REQUEST_IN_PROGRESS,
                "the original request is still processing",
            )
        if record.stream or record.status in {
            TEXT_INFERENCE_IDEMPOTENCY_STATUS_STREAM_COMPLETED,
            TEXT_INFERENCE_IDEMPOTENCY_STATUS_STREAM_INTERRUPTED,
        }:
            self._raise(
                record,
                ErrorCodeEnum.IDEMPOTENCY_STREAM_NOT_REPLAYABLE,
                "streaming responses are not replayable; do not retry after provider dispatch",
            )
        if record.status == TEXT_INFERENCE_IDEMPOTENCY_STATUS_FAILED:
            self._raise(
                record,
                ErrorCodeEnum.IDEMPOTENCY_RETRY_UNSAFE,
                "the original attempt failed with unknown dispatch state; generate a new attempt only after reconciliation",
            )
        self._raise(
            record,
            ErrorCodeEnum.IDEMPOTENCY_RETRY_UNSAFE,
            f"idempotency record is not replayable (status={record.status})",
        )

    async def complete_sync(
        self,
        record_uuid: str,
        *,
        response_body: dict[str, Any],
    ) -> TextInferenceIdempotencyRecord:
        return await self._repository.complete_sync(
            record_uuid,
            response_body=response_body,
        )

    async def complete_stream(
        self,
        record_uuid: str,
        *,
        interrupted: bool,
        error_code: str | None = None,
        error_message: str | None = None,
    ) -> TextInferenceIdempotencyRecord:
        return await self._repository.complete_stream(
            record_uuid,
            interrupted=interrupted,
            error_code=error_code,
            error_message=error_message,
        )

    async def fail(
        self,
        record_uuid: str,
        *,
        error_code: str | None,
        error_message: str,
    ) -> TextInferenceIdempotencyRecord:
        return await self._repository.fail(
            record_uuid,
            error_code=error_code,
            error_message=error_message,
        )

    @staticmethod
    def _raise(
        record: TextInferenceIdempotencyRecord,
        code: ErrorCodeEnum,
        message: str,
    ) -> None:
        raise TextInferenceIdempotencyException(
            code=code,
            message=message,
            original_request_id=record.original_request_id,
            payload_fingerprint=record.payload_fingerprint,
            idempotency_status=record.status,
            provider_dispatched=record.provider_dispatched,
            original_error_code=record.error_code,
            original_error_message=record.error_message,
        )


def fingerprint_text_inference_payload(
    payload: Mapping[str, Any],
    *,
    stream: bool,
) -> str:
    canonical = _drop_none(dict(payload))
    canonical["stream"] = bool(stream)
    return _sha256_json(canonical)


def _drop_none(value: Any) -> Any:
    if isinstance(value, dict):
        return {str(key): _drop_none(item) for key, item in value.items() if item is not None}
    if isinstance(value, list):
        return [_drop_none(item) for item in value]
    return value


def _sha256_json(value: Any) -> str:
    encoded = json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()
