"""Stable 409 errors for text-inference idempotency decisions."""

from __future__ import annotations

from typing import Any

from fastapi import status

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException


class TextInferenceIdempotencyException(AppBaseException):
    def __init__(
        self,
        *,
        code: ErrorCodeEnum,
        message: str,
        original_request_id: str,
        payload_fingerprint: str,
        idempotency_status: str,
        provider_dispatched: bool | None,
        original_error_code: str | None = None,
        original_error_message: str | None = None,
    ) -> None:
        details: dict[str, Any] = {
            "category": "idempotency_conflict",
            "original_request_id": original_request_id,
            "payload_fingerprint": payload_fingerprint,
            "idempotency_status": idempotency_status,
            "provider_dispatched": False,
            "original_provider_dispatched": provider_dispatched,
            "safe_to_retry": False,
        }
        # Why the original attempt ended (stream error frame / cancellation /
        # exception). Lets the client tell "provider failed, use a new key" from
        # "I disconnected" without a support ticket.
        if original_error_code:
            details["original_error_code"] = original_error_code
        if original_error_message:
            details["original_error_message"] = original_error_message[:500]
        super().__init__(
            code=code.value,
            message=message,
            status_code=status.HTTP_409_CONFLICT,
            upstream_error=details,
        )
