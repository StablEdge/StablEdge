"""HTTP helpers shared by the ASR engine adapters.

Failure classes:

* :class:`AsrUpstreamTransientException` -- connect failure / connect timeout,
  HTTP 429 / 502 / 503: the upstream did not process the call; the task
  service retries the same row before moving on.
* :class:`RetryableProviderException` -- HTTP 401 / 403 / 408 / other 5xx,
  read timeout, broken connection: the next row may succeed.
* :class:`ProviderException` -- any other non-2xx answer: no other row helps.
"""

from __future__ import annotations

import httpx

from stabledge_mh.config.asr_constants import (
    ASR_RETRYABLE_HTTP_STATUSES,
    ASR_TRANSIENT_HTTP_STATUSES,
    ASR_UPSTREAM_DETAIL_MAX_CHARS,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.asr_task_exception import AsrUpstreamTransientException
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.exceptions.retryable import RetryableProviderException

_SERVER_ERROR_MIN = 500
# Raised before the request reached the upstream: safe to send it again.
_TRANSIENT_TRANSPORT_ERRORS: tuple[type[httpx.HTTPError], ...] = (
    httpx.ConnectError,
    httpx.ConnectTimeout,
)


def is_retryable_http_status(status_code: int) -> bool:
    """401 / 403 / 408 / 429 / 5xx: the next row of the same model may still succeed."""
    return status_code >= _SERVER_ERROR_MIN or status_code in ASR_RETRYABLE_HTTP_STATUSES


def response_detail(response: httpx.Response) -> str:
    """Log-only excerpt of an error body (JSON ``detail`` when present)."""
    try:
        body = response.json()
    except ValueError:
        return response.text[:ASR_UPSTREAM_DETAIL_MAX_CHARS]
    detail = body.get("detail") if isinstance(body, dict) else None
    return str(detail if detail is not None else body)[:ASR_UPSTREAM_DETAIL_MAX_CHARS]


def endpoint_url(base_url: str, path: str) -> str:
    """``base_url`` without trailing slashes plus the upstream ``path``."""
    return f"{base_url.strip().rstrip('/')}{path}"


def upstream_http_error(
    response: httpx.Response, message: str
) -> ProviderException | RetryableProviderException:
    """Exception for a non-2xx answer; ``message`` is the fixed caller-visible text.

    The body excerpt goes to ``upstream_error`` (logs only). The returned
    object is a :class:`ProviderException` for the non-retryable statuses and a
    (transient) :class:`RetryableProviderException` otherwise; the code is
    always ``PROVIDER_CALL_FAILED``.
    """
    status_code = response.status_code
    upstream_error = {"status_code": status_code, "detail": response_detail(response)}
    code = ErrorCodeEnum.PROVIDER_CALL_FAILED
    if status_code in ASR_TRANSIENT_HTTP_STATUSES:
        return AsrUpstreamTransientException(
            message=message, code=code, upstream_error=upstream_error
        )
    if is_retryable_http_status(status_code):
        return RetryableProviderException(message=message, code=code, upstream_error=upstream_error)
    return ProviderException(message=message, code=code, upstream_error=upstream_error)


def upstream_transport_error(
    exc: httpx.HTTPError, mapped: RetryableProviderException, message: str
) -> RetryableProviderException:
    """Re-wrap ``map_transport_error``'s result with a fixed message.

    Keeps the precise code and ``upstream_error``; connect failures become
    :class:`AsrUpstreamTransientException` (same-row retry).
    """
    error_type = (
        AsrUpstreamTransientException
        if isinstance(exc, _TRANSIENT_TRANSPORT_ERRORS)
        else RetryableProviderException
    )
    return error_type(
        message=message, code=ErrorCodeEnum(mapped.code), upstream_error=mapped.upstream_error
    )


__all__ = [
    "endpoint_url",
    "is_retryable_http_status",
    "response_detail",
    "upstream_http_error",
    "upstream_transport_error",
]
