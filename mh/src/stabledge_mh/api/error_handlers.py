# Global API error handlers and validation mapping.
#
# P2 contract-literals cleanup: HTTP status codes route through the
# standard ``fastapi.status`` constants instead of bare integers. This
# keeps the error-code mapping searchable (every ``HTTP_429_...``
# lookup finds every rate-limit branch in one go) and prevents the
# class of bug where a typo turns "429" into "492".
import json
from http import HTTPStatus
from typing import Any

from fastapi import Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from stabledge_mh.api.schemas.response.common import CommonResponse
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.infra.logging.logger import get_logger

# Shares the ``model_hub.api`` namespace with ``RequestContextMiddleware`` so a
# single logger filter yields the whole request lifecycle: the ``request
# completed`` access line plus the error detail behind its status code.
logger = get_logger("model_hub.api")

# Upstream diagnostics are echoed verbatim and some relays append the entire
# offending request, so both fields are capped before they reach the log.
_LOG_MESSAGE_MAX_CHARS = 1000
_LOG_UPSTREAM_ERROR_MAX_CHARS = 2000


# Preferred HTTP status of an error raised without one. Every code sits in
# exactly one group (a unit test checks it); unlisted codes map to 500.
_ERROR_STATUS_GROUPS: tuple[tuple[int, frozenset[ErrorCodeEnum]], ...] = (
    (
        # Starlette 1.0 deprecates ``HTTP_422_UNPROCESSABLE_ENTITY`` (warning on
        # access, here at import) while older Starlette lacks the new name.
        HTTPStatus.UNPROCESSABLE_ENTITY.value,
        frozenset(
            {
                ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
                ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
                ErrorCodeEnum.FILE_ID_NOT_SUPPORTED,
                ErrorCodeEnum.IMAGE_CONTENT_FILTERED,
                ErrorCodeEnum.MCP_TOOL_LOOP_LIMIT,
                ErrorCodeEnum.MODEL_PRICES_CURRENCY_NOT_SERVED,
            }
        ),
    ),
    (
        status.HTTP_400_BAD_REQUEST,
        frozenset(
            {
                ErrorCodeEnum.VALIDATION_ERROR,
                ErrorCodeEnum.VALIDATION_UNSUPPORTED_FIELD,
                ErrorCodeEnum.MODEL_NOT_FOUND,
                ErrorCodeEnum.REFERENCE_IMAGE_FETCH_FAILED,
                ErrorCodeEnum.PRICING_POLICY_INVALID,
                ErrorCodeEnum.LLM_CONFIGURATION_INVALID,
                ErrorCodeEnum.LLM_CONFIGURATION_CREDENTIAL_INVALID,
                ErrorCodeEnum.MCP_SERVER_NOT_CONFIGURED,
                ErrorCodeEnum.MCP_UNSUPPORTED,
                ErrorCodeEnum.INVALID_TOOL_HISTORY,
                ErrorCodeEnum.CONTEXT_LENGTH_EXCEEDED,
            }
        ),
    ),
    (
        status.HTTP_404_NOT_FOUND,
        frozenset(
            {
                ErrorCodeEnum.MODEL_NOT_AVAILABLE,
                ErrorCodeEnum.IMAGE_JOB_NOT_FOUND,
                ErrorCodeEnum.API_POOL_NOT_FOUND,
                ErrorCodeEnum.LLM_CONFIGURATION_NOT_FOUND,
                ErrorCodeEnum.VIDEO_TASK_NOT_FOUND,
                ErrorCodeEnum.ASR_TASK_NOT_FOUND,
                ErrorCodeEnum.MODEL_VENDOR_NOT_FOUND,
            }
        ),
    ),
    (
        status.HTTP_409_CONFLICT,
        frozenset(
            {
                ErrorCodeEnum.API_POOL_CONFLICT,
                ErrorCodeEnum.PRICING_POLICY_REVISION_CONFLICT,
                ErrorCodeEnum.LLM_CONFIGURATION_REVISION_CONFLICT,
                ErrorCodeEnum.LLM_CONFIGURATION_IDEMPOTENCY_CONFLICT,
                ErrorCodeEnum.LLM_CONFIGURATION_CONFLICT,
                ErrorCodeEnum.IDEMPOTENCY_KEY_REUSED,
                ErrorCodeEnum.IDEMPOTENCY_REQUEST_IN_PROGRESS,
                ErrorCodeEnum.IDEMPOTENCY_RETRY_UNSAFE,
                ErrorCodeEnum.IDEMPOTENCY_STREAM_NOT_REPLAYABLE,
                ErrorCodeEnum.IDEMPOTENCY_KEY_EXPIRED,
                ErrorCodeEnum.MODEL_VENDOR_CONFLICT,
                ErrorCodeEnum.MODEL_VENDOR_IN_USE,
            }
        ),
    ),
    (
        status.HTTP_403_FORBIDDEN,
        frozenset({ErrorCodeEnum.API_POOL_ACCESS_DENIED, ErrorCodeEnum.COMPANY_SCOPE_FORBIDDEN}),
    ),
    (
        status.HTTP_401_UNAUTHORIZED,
        frozenset(
            {
                ErrorCodeEnum.PROVIDER_AUTH_FAILED,
                ErrorCodeEnum.ADMIN_AUTH_REQUIRED,
                ErrorCodeEnum.ADMIN_AUTH_FAILED,
                ErrorCodeEnum.COMPANY_SCOPE_AUTH_REQUIRED,
                ErrorCodeEnum.COMPANY_SCOPE_AUTH_FAILED,
            }
        ),
    ),
    (
        # Same as the default, listed so the intent is explicit.
        status.HTTP_500_INTERNAL_SERVER_ERROR,
        frozenset({ErrorCodeEnum.CONFIG_ERROR, ErrorCodeEnum.VIDEO_TASK_PERSIST_FAILED}),
    ),
    (
        status.HTTP_503_SERVICE_UNAVAILABLE,
        frozenset(
            {
                ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
                ErrorCodeEnum.IMAGE_JOB_QUEUE_UNAVAILABLE,
                ErrorCodeEnum.LLM_CONFIGURATION_WRITES_DISABLED,
                ErrorCodeEnum.MODEL_NOT_CALLABLE,
                ErrorCodeEnum.VIDEO_TASK_QUEUE_UNAVAILABLE,
                ErrorCodeEnum.PROVIDER_OVERLOADED,
                ErrorCodeEnum.PROVIDER_QUOTA_EXHAUSTED,
                ErrorCodeEnum.ASR_TASK_QUEUE_FULL,
            }
        ),
    ),
    (
        status.HTTP_429_TOO_MANY_REQUESTS,
        frozenset({ErrorCodeEnum.PROVIDER_RATE_LIMITED, ErrorCodeEnum.MODEL_PRICES_RATE_LIMITED}),
    ),
    (
        status.HTTP_502_BAD_GATEWAY,
        frozenset(
            {
                ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
                ErrorCodeEnum.PROVIDER_CALL_FAILED,
                ErrorCodeEnum.IMAGE_OUTPUT_EMPTY,
                ErrorCodeEnum.IMAGE_OUTPUT_MALFORMED,
                ErrorCodeEnum.IMAGE_OSS_PERSIST_FAILED,
                ErrorCodeEnum.VIDEO_OSS_PERSIST_FAILED,
                ErrorCodeEnum.MCP_DISCOVERY_FAILED,
                ErrorCodeEnum.MCP_TOOL_CALL_FAILED,
                ErrorCodeEnum.PROVIDER_CONNECTION_FAILED,
                ErrorCodeEnum.PROVIDER_UPSTREAM_DISCONNECTED,
            }
        ),
    ),
    (
        status.HTTP_504_GATEWAY_TIMEOUT,
        frozenset(
            {
                ErrorCodeEnum.MCP_TIMEOUT,
                ErrorCodeEnum.PROVIDER_CONNECT_TIMEOUT,
                ErrorCodeEnum.PROVIDER_READ_TIMEOUT,
                ErrorCodeEnum.PROVIDER_TIMEOUT,
            }
        ),
    ),
    (status.HTTP_501_NOT_IMPLEMENTED, frozenset({ErrorCodeEnum.CAPABILITY_NOT_IMPLEMENTED})),
)
_STATUS_BY_ERROR_CODE: dict[str, int] = {
    code.value: http_status for http_status, codes in _ERROR_STATUS_GROUPS for code in codes
}
# 5xx refusals that shed load on purpose (refused before any work is done, the
# client is told to retry later): logged as WARNING so a full queue does not
# alert like a fault (multi-engine ASR design R30). Other 5xx stay ERROR.
_LOAD_SHEDDING_ERROR_CODES = frozenset({ErrorCodeEnum.ASR_TASK_QUEUE_FULL.value})
# Top-level ``retryable`` of every error body (DAB alignment 12-13): ``true`` /
# ``false`` when the exception type says so, ``null`` when the hub cannot tell
# (callers then fall back to their own error_code / status table, which is the
# behaviour of clients that do not read the field at all).
RESPONSE_KEY_RETRYABLE = "retryable"


def _status_code_for_error(error_code: str) -> int:
    """
    Map a domain ``error_code`` string to a preferred HTTP status when none is set.

    :param error_code: application error code enum value as string.
    :return: HTTP status code to use for the error response.
    """
    return _STATUS_BY_ERROR_CODE.get(error_code, status.HTTP_500_INTERNAL_SERVER_ERROR)


def _exception_verdict(exc: BaseException) -> bool | None:
    """Same rule as the mid-stream error frame: by exception type, never by provider."""
    if isinstance(exc, RetryableProviderException):
        return True
    if isinstance(exc, (NonRetryableProviderException, ValidationException)):
        return False
    return None


def retryable_verdict(exc: AppBaseException, status_code: int) -> bool | None:
    """
    ``retryable`` of the error body for an application exception.

    Load-shedding 503 refusals are retryable; otherwise the exception type
    decides, looking one ``__cause__`` deep so an exhausted failover that
    re-wraps the last attempt keeps its verdict. ``None`` when undecided.

    :param exc: the exception being rendered.
    :param status_code: HTTP status of the response.
    :return: the verdict, or ``None`` to let the caller decide from the code.
    """
    if (
        status_code == status.HTTP_503_SERVICE_UNAVAILABLE
        and exc.code in _LOAD_SHEDDING_ERROR_CODES
    ):
        return True
    verdict = _exception_verdict(exc)
    if verdict is None and exc.__cause__ is not None:
        verdict = _exception_verdict(exc.__cause__)
    return verdict


def _truncate(text: str, limit: int) -> str:
    """
    Clip ``text`` for logging, recording the original length when it is cut.

    :param text: value to log.
    :param limit: maximum number of characters to keep.
    :return: the text itself, or a clipped form annotated with the full length.
    """
    if len(text) <= limit:
        return text
    return f"{text[:limit]}...<truncated, {len(text)} chars total>"


def _compact_upstream_error(upstream_error: dict[str, Any] | None) -> str:
    """
    Render the provider-native diagnostic payload as one clipped log field.

    :param upstream_error: provider payload attached to the exception, if any.
    :return: single-line JSON, or an empty string when there is nothing to log.
    """
    if not upstream_error:
        return ""
    try:
        text = json.dumps(upstream_error, ensure_ascii=False, separators=(",", ":"))
    except (TypeError, ValueError):
        text = repr(upstream_error)
    return _truncate(text, _LOG_UPSTREAM_ERROR_MAX_CHARS)


def _error_response(
    request: Request,
    status_code: int,
    error_code: str,
    message: str,
    upstream_error: dict[str, Any] | None = None,
    retryable: bool | None = None,
) -> JSONResponse:
    """
    Build a JSON error payload including trace identifiers when present.

    :param request: current request, for reading ``trace_id`` / ``request_id`` from state.
    :param status_code: HTTP status for the response.
    :param error_code: machine-readable error code for clients.
    :param message: human-readable error description.
    :param upstream_error: optional provider-native diagnostic payload.
    :param retryable: top-level verdict; ``None`` is sent as ``null`` (undecided).
    :return: a ``JSONResponse`` wrapping ``CommonResponse`` content.
    """
    trace_id = getattr(request.state, "trace_id", None)
    request_id = getattr(request.state, "request_id", None)
    # Every error response funnels through here, so this is the one place that
    # records why a request failed. Without it an upstream rejection reached the
    # client but left nothing server-side except an uncaught-exception stack,
    # making trace-level diagnosis impossible after the fact.
    is_fault = (
        status_code >= status.HTTP_500_INTERNAL_SERVER_ERROR
        and error_code not in _LOAD_SHEDDING_ERROR_CODES
    )
    emit = logger.error if is_fault else logger.warning
    emit(
        "error response method=%s path=%s status=%d error_code=%s trace_id=%s "
        "request_id=%s message=%s upstream_error=%s",
        request.method,
        request.url.path,
        status_code,
        error_code,
        trace_id,
        request_id,
        _truncate(message, _LOG_MESSAGE_MAX_CHARS),
        _compact_upstream_error(upstream_error),
    )
    payload = CommonResponse(
        success=False,
        error_code=error_code,
        message=message,
        trace_id=trace_id,
        request_id=request_id,
        upstream_error=upstream_error,
    )
    # Error bodies only: success bodies share CommonResponse and stay unchanged.
    content = payload.model_dump()
    content[RESPONSE_KEY_RETRYABLE] = retryable
    return JSONResponse(status_code=status_code, content=content)


async def app_base_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """
    Handle ``AppBaseException`` and coerce unknown errors to a generic 500 response.

    :param request: the failed request, for trace metadata on the error body.
    :param exc: the exception raised during request handling.
    :return: a JSON error response with an appropriate status code.
    """
    if not isinstance(exc, AppBaseException):
        return _error_response(
            request=request,
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            error_code="INTERNAL_ERROR",
            message="internal server error",
        )
    status_code = exc.status_code
    if status_code is None:
        status_code = _status_code_for_error(exc.code)
    message = exc.message
    if (
        status_code >= status.HTTP_500_INTERNAL_SERVER_ERROR
        and exc.code == ErrorCodeEnum.CONFIG_ERROR.value
    ):
        message = "service configuration error"
    upstream_error = exc.upstream_error
    return _error_response(
        request=request,
        status_code=status_code,
        error_code=exc.code,
        message=message,
        upstream_error=upstream_error,
        retryable=retryable_verdict(exc, status_code),
    )


def _validation_message(exc: RequestValidationError) -> str:
    """The errors worded as ``str(exc)`` words them, without the endpoint context.

    FastAPI (0.13x) appends the endpoint's source file, line and route to
    ``str(exc)``; returned as is, every client would see the server's paths.

    :param exc: the request validation failure.
    :return: ``"<n> validation error(s):"`` and one indented line per error.
    """
    errors = exc.errors()
    lines = [f"{len(errors)} validation error{'s' if len(errors) != 1 else ''}:"]
    lines.extend(f"  {error}" for error in errors)
    return "\n".join(lines)


async def request_validation_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """
    Map request validation failures (e.g. FastAPI body errors) to HTTP 400.

    :param request: the failed request, for trace metadata on the error body.
    :param exc: the validation exception instance.
    :return: a JSON error response with ``VALIDATION_ERROR`` semantics; the
        message never carries the endpoint's source location.
    """
    if isinstance(exc, RequestValidationError):
        message = _validation_message(exc)
    else:
        message = str(exc)
    return _error_response(
        request=request,
        status_code=status.HTTP_400_BAD_REQUEST,
        error_code=ErrorCodeEnum.VALIDATION_ERROR.value,
        message=message,
        retryable=False,  # the same body fails the same way
    )


async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """
    Last-resort handler for any exception not mapped elsewhere.

    :param request: the failed request, for trace metadata on the error body.
    :param exc: the unhandled exception.
    :return: a JSON 500 error response with ``INTERNAL_ERROR``.
    """
    # The client body stays generic, but operators need the concrete exception
    # type in the access log to tell a leaked upstream transport error from a
    # genuine hub bug (2026-09-10: ``httpx.ConnectTimeout`` surfaced as 500).
    logger.error(
        "unhandled exception type=%s.%s detail=%s path=%s trace_id=%s request_id=%s",
        type(exc).__module__,
        type(exc).__name__,
        _truncate(str(exc) or "<empty>", 500),
        request.url.path,
        getattr(request.state, "trace_id", None),
        getattr(request.state, "request_id", None),
    )
    return _error_response(
        request=request,
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        error_code="INTERNAL_ERROR",
        message="internal server error",
    )
