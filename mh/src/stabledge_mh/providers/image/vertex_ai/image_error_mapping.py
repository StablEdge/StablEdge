"""Map Vertex AI vendor errors to hub ``ErrorCodeEnum``.

Migrated from ``vertex_ai_backend/app/core/exceptions.py`` (the 9
``VERTEX_AI_*`` codes). The function never re-uses Vertex's
``VERTEX_AI_*`` prefix in hub exceptions; hub errors that leak Vertex-
prefixed strings to the API client violate
``provider接入规范.md`` §6 rule 5 and must be caught at review.

Vendor → hub mapping:

| Vendor signal                         | Hub error code            | HTTP |
|---------------------------------------|---------------------------|------|
| auth failure (401 / api_key invalid)  | ``PROVIDER_AUTH_FAILED``  | 401  |
| permission denied                     | ``PROVIDER_AUTH_FAILED``  | 401  |
| 404 / NOT_FOUND (publisher model)     | ``MODEL_NOT_AVAILABLE``   | 404 (non-retryable) |
| safety / content filter               | ``IMAGE_CONTENT_FILTERED``| 422  |
| 429 / quota exhausted                 | ``PROVIDER_RATE_LIMITED`` | 429  |
| 400 invalid argument                  | ``VALIDATION_ERROR``      | 400  |
| 5xx / transport error                 | ``PROVIDER_CALL_FAILED``  | 502 (retryable) |
| empty / malformed response            | ``IMAGE_OUTPUT_MALFORMED``| 502 (non-retryable) |
| generic unexpected exception          | ``PROVIDER_CALL_FAILED``  | 502 (retryable) |
"""

from __future__ import annotations

from http import HTTPStatus

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)

# Substrings that indicate authentication failure. Match in lowercase.
_AUTH_FAILURE_HINTS: tuple[str, ...] = (
    "unauthenticated",
    "unauthorized",
    "permission_denied",
    "permission denied",
    "invalid_api_key",
    "invalid api key",
    "api key not valid",
    "api key not found",
)

# Substrings that indicate the vendor reported a content / safety block.
_CONTENT_FILTER_HINTS: tuple[str, ...] = (
    "safety",
    "responsible_ai",
    "responsibleai",
    "content_filter",
    "blocked",
)

# Substrings indicating a quota / rate limit.
_RATE_LIMIT_HINTS: tuple[str, ...] = (
    "quota",
    "rate limit",
    "rate_limit",
    "resource_exhausted",
    "too many requests",
)

# Canonical gRPC status string carried by ``google.genai`` 404 errors.
_VENDOR_STATUS_NOT_FOUND: str = "NOT_FOUND"

# Substrings that look like client-side validation problems (400).
_VALIDATION_HINTS: tuple[str, ...] = (
    "invalid_argument",
    "invalid argument",
    "failed_precondition",
    "bad request",
)


def map_vendor_exception_to_hub(exc: Exception) -> Exception:
    """Translate an arbitrary ``google.genai`` exception into a hub error.

    The returned exception is meant to be ``raise``d by the caller;
    this function never raises itself.
    """
    text = (str(exc) or exc.__class__.__name__).lower()
    status_code = _coerce_status_code(exc)
    upstream_payload = _upstream_error_payload(exc=exc, status_code=status_code)

    if status_code == HTTPStatus.UNAUTHORIZED or _matches_any(text, _AUTH_FAILURE_HINTS):
        return NonRetryableProviderException(
            message="image provider authentication failed",
            code=ErrorCodeEnum.PROVIDER_AUTH_FAILED,
            status_code=HTTPStatus.UNAUTHORIZED,
            upstream_error=upstream_payload,
        )

    if status_code == HTTPStatus.NOT_FOUND or _vendor_status_of(exc) == _VENDOR_STATUS_NOT_FOUND:
        # ``google.genai.errors.ClientError`` 404 ("Publisher Model ... was
        # not found or your project does not have access to it"): the
        # model / region binding is wrong for this credential. Retrying the
        # same request can never succeed, so the worker must not retry.
        # Matches the Azure / Volcengine 404 mapping.
        return NonRetryableProviderException(
            message="requested image model is not available",
            code=ErrorCodeEnum.MODEL_NOT_AVAILABLE,
            status_code=HTTPStatus.NOT_FOUND,
            upstream_error=upstream_payload,
        )

    if _matches_any(text, _CONTENT_FILTER_HINTS):
        return NonRetryableProviderException(
            message="image request or result was rejected by content safety filters",
            code=ErrorCodeEnum.IMAGE_CONTENT_FILTERED,
            status_code=HTTPStatus.UNPROCESSABLE_ENTITY,
            upstream_error=upstream_payload,
        )

    if status_code == HTTPStatus.TOO_MANY_REQUESTS or _matches_any(text, _RATE_LIMIT_HINTS):
        return RetryableProviderException(
            message="image provider is temporarily rate-limited; please retry later",
            code=ErrorCodeEnum.PROVIDER_RATE_LIMITED,
            status_code=HTTPStatus.TOO_MANY_REQUESTS,
            upstream_error=upstream_payload,
        )

    if status_code == HTTPStatus.BAD_REQUEST or _matches_any(text, _VALIDATION_HINTS):
        return NonRetryableProviderException(
            message="image provider rejected the request parameters",
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=HTTPStatus.BAD_REQUEST,
            upstream_error=upstream_payload,
        )

    if status_code is not None and (HTTPStatus.INTERNAL_SERVER_ERROR <= status_code < 600):
        return RetryableProviderException(
            message="image provider call failed; please retry",
            code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            status_code=HTTPStatus.BAD_GATEWAY,
            upstream_error=upstream_payload,
        )

    # Fallback: assume transport-level failure and let the application
    # service decide whether to retry the next credential.
    return RetryableProviderException(
        message="image provider call failed; please retry",
        code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
        status_code=HTTPStatus.BAD_GATEWAY,
        upstream_error=upstream_payload,
    )


def _upstream_error_payload(
    *,
    exc: Exception,
    status_code: int | None,
) -> dict[str, object]:
    """Return raw google-genai exception context without credentials."""
    return {
        "provider": "vertex_ai",
        "exception_type": f"{exc.__class__.__module__}.{exc.__class__.__name__}",
        "status_code": status_code,
        "message": str(exc) or exc.__class__.__name__,
    }


def _vendor_status_of(exc: Exception) -> str:
    """Return the canonical gRPC-style status string (``NOT_FOUND`` ...).

    ``google.genai.errors.APIError`` exposes it as ``status`` (a string);
    other exception types return ``""``.
    """
    value = getattr(exc, "status", None)
    return value.strip().upper() if isinstance(value, str) else ""


def _matches_any(text: str, hints: tuple[str, ...]) -> bool:
    return any(hint in text for hint in hints)


def _coerce_status_code(exc: Exception) -> int | None:
    """Best-effort extraction of an HTTP status code from a vendor exception.

    Different ``google.api_core`` versions expose status codes as
    ``code`` (gRPC-style) / ``status_code`` / ``http_status``. We try
    every channel and return ``None`` when nothing usable is found.
    """
    for attr in ("status_code", "http_status", "status"):
        value = getattr(exc, attr, None)
        if isinstance(value, int) and 100 <= value <= 599:
            return value
    code = getattr(exc, "code", None)
    if isinstance(code, int) and 100 <= code <= 599:
        return code
    return None
