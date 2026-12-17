"""Map Volcengine Ark vendor errors to hub ``ErrorCodeEnum``.

Vendor → hub mapping (matches ``provider接入规范.md`` §6 rule 5):

| Volcengine status / code      | Hub error code            | HTTP |
|-------------------------------|---------------------------|------|
| 401 / 403 / authentication    | PROVIDER_AUTH_FAILED      | 401  |
| 404 / model_not_available     | MODEL_NOT_AVAILABLE       | 404  |
| 400 / invalid_request         | VALIDATION_ERROR          | 400  |
| ContentSafety / Content_Filter| IMAGE_CONTENT_FILTERED    | 422  |
| 429                           | PROVIDER_RATE_LIMITED     | 429  |
| 5xx                           | PROVIDER_CALL_FAILED      | 502  |
| malformed 200 body            | IMAGE_OUTPUT_MALFORMED    | 502  |

The hub never echoes Volcengine's vendor-prefixed error code on the
wire; the canonical code list lives on the hub and stays
vendor-neutral so SQL pricing strategy and audit trails remain stable
when providers rotate code names.
"""

from __future__ import annotations

from http import HTTPStatus
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.providers.image.volcengine.volcengine_constants import (
    CONTENT_FILTER_UPSTREAM_CODES,
    FIELD_CODE,
    FIELD_ERROR,
    FIELD_MESSAGE,
)

_AUTH_UPSTREAM_CODES: frozenset[str] = frozenset(
    {
        "authenticationerror",
        "invalidapikey",
        "missingapikey",
        "permissiondenied",
        "unauthorized",
        "forbidden",
    }
)
_MODEL_UNAVAILABLE_UPSTREAM_CODES: frozenset[str] = frozenset(
    {
        "modelnotfound",
        "model_not_found",
        "model_not_available",
        "endpoint_not_found",
    }
)
_RATE_LIMIT_UPSTREAM_CODES: frozenset[str] = frozenset(
    {
        "ratelimitexceeded",
        "rate_limit_exceeded",
        "throttled",
        "quotaexceeded",
        "quota_exceeded",
    }
)


def extract_upstream_error(body: dict[str, Any]) -> dict[str, Any]:
    """Extract the Volcengine ``error`` envelope from a JSON body."""
    error = body.get(FIELD_ERROR)
    if isinstance(error, dict):
        return error
    if FIELD_CODE in body or FIELD_MESSAGE in body:
        return body
    return {}


def map_volcengine_response_to_exception(
    *,
    status_code: int,
    body: dict[str, Any],
    target_label: str,
) -> Exception:
    """Translate a non-200 Volcengine response into a hub exception.

    The caller raises the returned exception. The function is pure
    (does not raise itself) so the caller can attach diagnostics
    without an extra ``except`` block. ``target_label`` is accepted for
    log-line parity with the Azure adapter; it is intentionally not
    embedded in user-facing messages so deployment names cannot leak.
    """
    upstream_error = extract_upstream_error(body)
    upstream_payload = _upstream_error_payload(
        status_code=status_code,
        upstream_error=upstream_error,
        body=body,
        target_label=target_label,
    )
    raw_code = upstream_error.get(FIELD_CODE)
    upstream_code = str(raw_code).strip().lower() if isinstance(raw_code, str) else ""
    if (
        status_code in {HTTPStatus.UNAUTHORIZED, HTTPStatus.FORBIDDEN}
        or upstream_code in _AUTH_UPSTREAM_CODES
    ):
        return NonRetryableProviderException(
            message="image provider authentication failed",
            code=ErrorCodeEnum.PROVIDER_AUTH_FAILED,
            status_code=HTTPStatus.UNAUTHORIZED,
            upstream_error=upstream_payload,
        )
    if status_code == HTTPStatus.NOT_FOUND or upstream_code in _MODEL_UNAVAILABLE_UPSTREAM_CODES:
        return NonRetryableProviderException(
            message="requested image model is not available",
            code=ErrorCodeEnum.MODEL_NOT_AVAILABLE,
            status_code=HTTPStatus.NOT_FOUND,
            upstream_error=upstream_payload,
        )
    if upstream_code in CONTENT_FILTER_UPSTREAM_CODES:
        return NonRetryableProviderException(
            message="image request or result was rejected by content safety filters",
            code=ErrorCodeEnum.IMAGE_CONTENT_FILTERED,
            status_code=HTTPStatus.UNPROCESSABLE_ENTITY,
            upstream_error=upstream_payload,
        )
    if status_code == HTTPStatus.TOO_MANY_REQUESTS or upstream_code in _RATE_LIMIT_UPSTREAM_CODES:
        return RetryableProviderException(
            message="image provider is temporarily rate-limited; please retry later",
            code=ErrorCodeEnum.PROVIDER_RATE_LIMITED,
            status_code=HTTPStatus.TOO_MANY_REQUESTS,
            upstream_error=upstream_payload,
        )
    if status_code == HTTPStatus.BAD_REQUEST:
        return NonRetryableProviderException(
            message="image provider rejected the request parameters",
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=HTTPStatus.BAD_REQUEST,
            upstream_error=upstream_payload,
        )
    if HTTPStatus.INTERNAL_SERVER_ERROR <= status_code < 600:
        return RetryableProviderException(
            message="image provider call failed; please retry",
            code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            status_code=HTTPStatus.BAD_GATEWAY,
            upstream_error=upstream_payload,
        )
    return NonRetryableProviderException(
        message="image provider call failed; please retry",
        code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
        status_code=HTTPStatus.BAD_GATEWAY,
        upstream_error=upstream_payload,
    )


_UPSTREAM_MESSAGE_MAX_CHARS = 1000


def _upstream_error_payload(
    *,
    status_code: int,
    upstream_error: dict[str, Any],
    body: dict[str, Any],
    target_label: str,
) -> dict[str, Any]:
    """Structured vendor diagnostics kept off the wire but available to logs / job rows.

    2026-09-10: a Volcengine 400 reached the client as a bare
    ``VALIDATION_ERROR`` and the original vendor ``code`` / ``message``
    were lost at this boundary, so nobody could tell which parameter was
    rejected. Keep them here (truncated) for operators.
    """
    payload: dict[str, Any] = {
        "provider": "volcengine",
        "status_code": int(status_code),
        "target": target_label,
    }
    raw_code = upstream_error.get(FIELD_CODE)
    if isinstance(raw_code, (str, int)):
        payload["code"] = str(raw_code)
    raw_message = upstream_error.get(FIELD_MESSAGE)
    if isinstance(raw_message, str) and raw_message:
        payload["message"] = raw_message[:_UPSTREAM_MESSAGE_MAX_CHARS]
    request_id = body.get("request_id") or upstream_error.get("request_id")
    if isinstance(request_id, str) and request_id:
        payload["request_id"] = request_id
    param = upstream_error.get("param")
    if isinstance(param, str) and param:
        payload["param"] = param
    error_type = upstream_error.get("type")
    if isinstance(error_type, str) and error_type:
        payload["type"] = error_type
    return payload


def malformed_response_exception(reason: str) -> Exception:
    """Build a non-retryable exception for malformed Volcengine 200 bodies."""
    return NonRetryableProviderException(
        message=reason,
        code=ErrorCodeEnum.IMAGE_OUTPUT_MALFORMED,
        status_code=HTTPStatus.BAD_GATEWAY,
    )
