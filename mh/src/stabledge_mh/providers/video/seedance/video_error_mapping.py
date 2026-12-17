"""Seedance upstream error mapping."""

from __future__ import annotations

from http import HTTPStatus
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)


def map_seedance_response_to_exception(
    *,
    status_code: int,
    body: dict[str, Any],
) -> RetryableProviderException | NonRetryableProviderException:
    """Map non-2xx Seedance responses onto hub provider exceptions."""
    message = _extract_message(body) or f"Seedance upstream returned HTTP {status_code}"
    if status_code == HTTPStatus.UNAUTHORIZED or status_code == HTTPStatus.FORBIDDEN:
        return NonRetryableProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_AUTH_FAILED,
            status_code=status_code,
            upstream_error=body,
        )
    if status_code == HTTPStatus.TOO_MANY_REQUESTS:
        return RetryableProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_RATE_LIMITED,
            status_code=status_code,
            upstream_error=body,
        )
    if 500 <= status_code <= 599:
        return RetryableProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            status_code=status_code,
            upstream_error=body,
        )
    return NonRetryableProviderException(
        message=message,
        code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
        status_code=status_code,
        upstream_error=body,
    )


def _extract_message(body: dict[str, Any]) -> str | None:
    error = body.get("error")
    if isinstance(error, dict):
        message = error.get("message")
        if isinstance(message, str) and message:
            return message
    message = body.get("message")
    return message if isinstance(message, str) and message else None


__all__ = ["map_seedance_response_to_exception"]
