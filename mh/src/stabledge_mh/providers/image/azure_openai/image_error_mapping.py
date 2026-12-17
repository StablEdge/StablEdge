"""Map Azure OpenAI vendor errors to hub ``ErrorCodeEnum``.

Migrated from ``azure_openai_backend/app/core/exceptions.py``.

Vendor → hub mapping (locked by provider接入规范.md §6 rule 5):

| Azure code (legacy) | Trigger                                | Hub error code            | HTTP |
|---------------------|----------------------------------------|---------------------------|------|
| AZURE_OPENAI_AUTH_FAILED | 401 / invalidapikey / permissiondenied | PROVIDER_AUTH_FAILED      | 401  |
| AZURE_OPENAI_DEPLOYMENT_NOT_FOUND | 404 / deploymentnotfound        | MODEL_NOT_AVAILABLE       | 404  |
| AZURE_OPENAI_RATE_LIMITED | 429                                  | PROVIDER_RATE_LIMITED     | 429  |
| AZURE_OPENAI_CONTENT_FILTER | content_filter / responsibleai_*    | IMAGE_CONTENT_FILTERED    | 422  |
| AZURE_OPENAI_RESPONSE_INVALID | malformed body / missing b64        | IMAGE_OUTPUT_MALFORMED    | 502  |
| AZURE_OPENAI_UPSTREAM_FAILED | 5xx / unexpected status             | PROVIDER_CALL_FAILED      | 502  |
| AZURE_OPENAI_INVALID_REQUEST | 400 with payload validation         | VALIDATION_ERROR          | 400  |
| AZURE_OPENAI_IMAGE_DECODE_FAILED | base64 decode failure           | IMAGE_OUTPUT_MALFORMED    | 502  |

The mapping never re-uses Azure's ``AZURE_OPENAI_*`` prefix in hub
exceptions; hub errors that leak Azure-prefixed strings to the API
client violate ``provider接入规范.md`` §6 rule 5 and must be caught at
review.
"""

from __future__ import annotations

from http import HTTPStatus
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.providers.image.azure_openai.azure_openai_constants import (
    CONTENT_FILTER_UPSTREAM_CODES,
    FIELD_CODE,
    FIELD_ERROR,
    FIELD_MESSAGE,
)


def extract_upstream_error(body: dict[str, Any]) -> dict[str, Any]:
    """Extract the Azure ``error`` envelope from a JSON body."""
    error = body.get(FIELD_ERROR)
    if isinstance(error, dict):
        return error
    if FIELD_CODE in body or FIELD_MESSAGE in body:
        return body
    return {}


def map_azure_response_to_exception(
    *,
    status_code: int,
    body: dict[str, Any],
    target_label: str,
) -> Exception:
    """Translate a non-200 Azure response into a hub exception instance.

    The caller raises the returned exception. The function is pure
    (does not raise itself) so the caller can attach diagnostics
    without an extra ``except`` block.
    """
    upstream_error = extract_upstream_error(body)
    upstream_payload = _upstream_error_payload(
        status_code=status_code,
        body=body,
        target_label=target_label,
    )
    raw_code = upstream_error.get(FIELD_CODE)
    upstream_code = str(raw_code).strip().lower() if isinstance(raw_code, str) else ""
    if status_code == HTTPStatus.UNAUTHORIZED or upstream_code in {
        "invalidapikey",
        "permissiondenied",
    }:
        return NonRetryableProviderException(
            message="image provider authentication failed",
            code=ErrorCodeEnum.PROVIDER_AUTH_FAILED,
            status_code=HTTPStatus.UNAUTHORIZED,
            upstream_error=upstream_payload,
        )
    if status_code == HTTPStatus.NOT_FOUND or upstream_code == "deploymentnotfound":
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
    if status_code == HTTPStatus.TOO_MANY_REQUESTS:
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


def _upstream_error_payload(
    *,
    status_code: int,
    body: dict[str, Any],
    target_label: str,
) -> dict[str, Any]:
    """Return the raw Azure error context without request credentials."""
    return {
        "provider": "azure_openai",
        "target": target_label,
        "status_code": status_code,
        "body": body,
    }


def malformed_response_exception(reason: str) -> Exception:
    """Build a non-retryable exception for malformed Azure 200 bodies.

    ``IMAGE_OUTPUT_MALFORMED`` is preferred over
    ``PROVIDER_RESPONSE_INCOMPLETE`` because the hub already exposes
    the former for image domain shape problems (see
    ``app/api/error_handlers.py``).
    """
    return NonRetryableProviderException(
        message=reason,
        code=ErrorCodeEnum.IMAGE_OUTPUT_MALFORMED,
        status_code=HTTPStatus.BAD_GATEWAY,
    )


def validation_error(reason: str) -> Exception:
    """Build a ``ValidationException`` for hub-side request validation."""
    return ValidationException(
        reason,
        code=ErrorCodeEnum.VALIDATION_ERROR,
        status_code=HTTPStatus.BAD_REQUEST,
    )
