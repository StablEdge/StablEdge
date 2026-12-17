"""The ``Idempotency-Key`` header dependency of the text inference routes.

Kept apart from :mod:`app.api.dependencies.text_idempotency` (which builds the
SQL-backed idempotency service and re-exports this function) so a route module
can declare the header without loading that builder.
"""

from __future__ import annotations

from fastapi import Header, status

from stabledge_mh.application.services.text_inference_idempotency_application_service import (
    validate_text_idempotency_key,
)
from stabledge_mh.config.text_inference_idempotency_constants import (
    TEXT_INFERENCE_IDEMPOTENCY_HEADER,
    TEXT_INFERENCE_IDEMPOTENCY_KEY_MAX_LENGTH,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException


async def get_optional_text_idempotency_key(
    raw: str | None = Header(
        default=None,
        alias=TEXT_INFERENCE_IDEMPOTENCY_HEADER,
    ),
) -> str | None:
    if raw is None:
        return None
    try:
        return validate_text_idempotency_key(
            raw,
            max_length=TEXT_INFERENCE_IDEMPOTENCY_KEY_MAX_LENGTH,
        )
    except ValueError as exc:
        raise ValidationException(
            message=str(exc),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=status.HTTP_400_BAD_REQUEST,
        ) from exc


__all__ = ["get_optional_text_idempotency_key"]
