"""Error bodies of the Me core: the MH ``CommonResponse`` plus ``details``.

Same shape as the configuration contract v0.2 §0.3, so the desktop can use
one error renderer for both editions.

Model-route errors (:class:`AppBaseException`) go through the server's
handler and then gain, in the Me core only (§11 Q5 / Q6):

* ``retryable: bool | null`` decided like the mid-stream error frame
  (retryable / non-retryable provider exception, validation error), also
  looking one ``__cause__`` deep so an exhausted failover keeps its verdict;
  503 load-shedding refusals are retryable;
* ``Retry-After``: the upstream hint on 429, ``2`` on the 503 load-shedding codes.
"""

from __future__ import annotations

import json
from typing import Any

from fastapi import Request
from fastapi.responses import JSONResponse

from stabledge_mh.api.error_handlers import app_base_exception_handler
from stabledge_mh.api.schemas.response.common import CommonResponse
from stabledge_mh.domain.exceptions.base_exception import AppBaseException
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.lite.constants import (
    HEADER_RETRY_AFTER,
    LOAD_SHEDDING_ERROR_CODES,
    LOAD_SHEDDING_RETRY_AFTER_SECONDS,
)
from stabledge_mh.lite.registry import OriginNotTrustedError
from stabledge_mh.providers.llm.upstream_retry_after import (
    UPSTREAM_ERROR_RETRY_AFTER_KEY,
    retry_after_from_headers,
)

_HTTP_TOO_MANY_REQUESTS = 429
_HTTP_SERVICE_UNAVAILABLE = 503
_CAUSE_CHAIN_MAX = 5
_RESPONSE_HEADERS_DROPPED = frozenset({"content-length", "content-type"})


class LiteHttpError(Exception):
    """Raised by Me core routes; rendered by :func:`lite_http_error_handler`."""

    def __init__(
        self,
        status_code: int,
        error_code: str,
        message: str,
        details: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.error_code = error_code
        self.message = message
        self.details = details
        self.headers = headers


def error_payload(
    *,
    error_code: str,
    message: str,
    trace_id: str | None,
    request_id: str | None,
    details: dict[str, Any] | None = None,
) -> dict[str, Any]:
    body = CommonResponse(
        success=False,
        error_code=error_code,
        message=message,
        trace_id=trace_id,
        request_id=request_id,
        upstream_error=None,
    ).model_dump()
    if details is not None:
        body["details"] = details
    return body


async def lite_http_error_handler(request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, LiteHttpError)
    return JSONResponse(
        status_code=exc.status_code,
        content=error_payload(
            error_code=exc.error_code,
            message=exc.message,
            trace_id=getattr(request.state, "trace_id", None),
            request_id=getattr(request.state, "request_id", None),
            details=exc.details,
        ),
        headers=exc.headers,
    )


def _verdict(exc: BaseException) -> bool | None:
    if isinstance(exc, OriginNotTrustedError):
        return False
    if isinstance(exc, RetryableProviderException):
        return True
    if isinstance(exc, (NonRetryableProviderException, ValidationException)):
        return False
    return None


def retryable_verdict(exc: AppBaseException, status_code: int) -> bool | None:
    """``retryable`` for the error body; ``None`` when the core cannot tell."""
    if status_code == _HTTP_SERVICE_UNAVAILABLE and exc.code in LOAD_SHEDDING_ERROR_CODES:
        return True
    verdict = _verdict(exc)
    if verdict is None and exc.__cause__ is not None:
        verdict = _verdict(exc.__cause__)
    return verdict


def upstream_retry_after(exc: BaseException) -> int | None:
    """Upstream ``Retry-After`` seconds carried by the exception or its causes.

    Looks at ``upstream_error[retry_after_seconds]`` (HTTP adapters) and at a
    chained SDK error's ``response.headers`` (SDK adapters raise ``from exc``).
    """
    node: BaseException | None = exc
    for _ in range(_CAUSE_CHAIN_MAX):
        if node is None:
            break
        upstream = getattr(node, "upstream_error", None)
        if isinstance(upstream, dict):
            value = upstream.get(UPSTREAM_ERROR_RETRY_AFTER_KEY)
            if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
                return value
        response = getattr(node, "response", None)
        headers = getattr(response, "headers", None)
        if headers is not None:
            try:
                seconds = retry_after_from_headers(headers)
            except (AttributeError, TypeError):
                seconds = None
            if seconds is not None:
                return seconds
        node = node.__cause__ or node.__context__
    return None


async def lite_app_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Server handler for :class:`AppBaseException`, plus the Me-only fields above."""
    base = await app_base_exception_handler(request, exc)
    if not isinstance(exc, AppBaseException):
        return base
    content = json.loads(bytes(base.body))
    content["retryable"] = retryable_verdict(exc, base.status_code)
    if isinstance(exc, OriginNotTrustedError):
        content["details"] = exc.details()
    headers = {
        name: value
        for name, value in base.headers.items()
        if name.lower() not in _RESPONSE_HEADERS_DROPPED
    }
    if base.status_code == _HTTP_TOO_MANY_REQUESTS:
        seconds = upstream_retry_after(exc)
        if seconds is not None:
            headers[HEADER_RETRY_AFTER] = str(seconds)
    elif base.status_code == _HTTP_SERVICE_UNAVAILABLE and exc.code in LOAD_SHEDDING_ERROR_CODES:
        headers[HEADER_RETRY_AFTER] = str(LOAD_SHEDDING_RETRY_AFTER_SECONDS)
    return JSONResponse(status_code=base.status_code, content=content, headers=headers)


__all__ = [
    "LiteHttpError",
    "error_payload",
    "lite_app_exception_handler",
    "lite_http_error_handler",
    "retryable_verdict",
    "upstream_retry_after",
]
