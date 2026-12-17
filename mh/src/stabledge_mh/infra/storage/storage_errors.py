"""Storage error classification for the multi-bucket failover decorator.

The Failover decorator must distinguish "this bucket failed in a way
another bucket might handle" (timeouts, 5xx, throttling) from
"every bucket would fail the same way" (auth errors, missing bucket,
malformed signatures, configuration errors). Misclassifying the
second kind as the first turns a clean fail-fast into N copies of
the same error spread across the bucket pool, hiding the real cause.

This module owns the classification logic:

* :class:`StorageError` is the base type for failures raised out of
  :mod:`app.infra.storage.failover_object_storage`. Callers above the
  decorator (notably :class:`ImageOssPersistService`) typically wrap
  these in a :class:`ProviderException` carrying
  ``ErrorCodeEnum.IMAGE_OSS_PERSIST_FAILED`` — they do not pattern-match
  on the subclass.
* :class:`RetryableStorageError` signals the decorator should advance
  to the next candidate bucket.
* :class:`NonRetryableStorageError` signals the decorator should
  re-raise immediately and skip every remaining candidate.
* :func:`classify_oss_upload_error` is the only entry point: pass it
  any exception caught around an ``ObjectStorage.put_object`` call and
  get back a typed wrapper.

Relation to the rest of the OSS stack:

* :mod:`app.infra.storage.failover_object_storage` catches every
  exception out of an underlying ``put_object`` call and feeds it
  through :func:`classify_oss_upload_error`.
* :mod:`app.infra.storage.oss_bucket_constants.StorageErrorKind`
  enumerates the labels the YAML schema accepts under
  ``failover.retryable_errors``; this module's :data:`_KIND_TO_CLASS`
  maps each label onto the concrete wrapper.
* :class:`app.domain.exceptions.configuration_exception.ConfigurationException`
  always classifies as non-retryable — a config error will reproduce
  on every bucket.

Not the place for:

* Provider-specific HTTP retry policy (handled by the provider adapters).
* Image-domain billing reactions (handled by ``ImageGenerationApplicationService``).
"""

from __future__ import annotations

from http import HTTPStatus
from typing import Final

from stabledge_mh.domain.exceptions.configuration_exception import ConfigurationException
from stabledge_mh.infra.storage.oss_bucket_constants import StorageErrorKind

# Status code constants. Defined here rather than inline so the
# magic-value audit only ever sees ``HTTPStatus.*`` references in
# this module.
_HTTP_TOO_MANY_REQUESTS: Final[int] = HTTPStatus.TOO_MANY_REQUESTS.value
_HTTP_FORBIDDEN: Final[int] = HTTPStatus.FORBIDDEN.value
_HTTP_NOT_FOUND: Final[int] = HTTPStatus.NOT_FOUND.value
_HTTP_SERVER_ERROR_FLOOR: Final[int] = 500
_HTTP_SERVER_ERROR_CEILING: Final[int] = 599


class StorageError(Exception):
    """Common base for failover-aware storage errors.

    ``kind`` records the failure category so log fields and tests can
    pattern-match without re-classifying the original exception.
    """

    def __init__(
        self,
        message: str,
        *,
        kind: StorageErrorKind | None,
        bucket_name: str | None = None,
    ) -> None:
        super().__init__(message)
        self.kind = kind
        self.bucket_name = bucket_name


class RetryableStorageError(StorageError):
    """Failure that another bucket might handle.

    Raised through :func:`classify_oss_upload_error` for timeouts,
    connection errors, HTTP 5xx, and HTTP 429.
    """


class NonRetryableStorageError(StorageError):
    """Failure that every bucket would observe identically.

    Raised for configuration errors, 403 Forbidden, 404 missing
    bucket, signature mismatches, and any exception kind the
    classifier does not explicitly recognise (conservative default).
    """


def _classify_oss2_error(exc: BaseException) -> StorageError | None:
    """Classify ``oss2.exceptions`` subclasses if oss2 is installed.

    Returns ``None`` when ``exc`` is not an oss2 error so the caller
    can fall through to other backend-specific classifiers.
    """
    try:
        import oss2.exceptions as oss_exc
    except ModuleNotFoundError:
        return None

    if not isinstance(exc, oss_exc.OssError):
        return None

    if isinstance(exc, oss_exc.RequestError):
        # ``oss2`` wraps requests-layer failures (timeouts, connection
        # resets) in ``RequestError`` and exposes the underlying
        # exception via ``.exception``. Both kinds are retryable.
        inner = getattr(exc, "exception", None)
        kind = _classify_requests_inner(inner)
        return RetryableStorageError(f"oss2 request error: {exc}", kind=kind)

    status = getattr(exc, "status", None)
    if isinstance(status, int):
        if status == _HTTP_TOO_MANY_REQUESTS:
            return RetryableStorageError(
                f"oss2 throttled (HTTP {status}): {exc}",
                kind=StorageErrorKind.THROTTLED,
            )
        if _HTTP_SERVER_ERROR_FLOOR <= status <= _HTTP_SERVER_ERROR_CEILING:
            return RetryableStorageError(
                f"oss2 server error (HTTP {status}): {exc}",
                kind=StorageErrorKind.SERVER_ERROR,
            )
        if status == _HTTP_FORBIDDEN:
            return NonRetryableStorageError(f"oss2 access denied (HTTP {status}): {exc}", kind=None)
        if status == _HTTP_NOT_FOUND:
            return NonRetryableStorageError(f"oss2 not found (HTTP {status}): {exc}", kind=None)

    # Any other OssError subclass (SignatureDoesNotMatch,
    # InvalidArgument, ClientError, etc.) reproduces on every bucket.
    return NonRetryableStorageError(f"oss2 error: {exc}", kind=None)


def _classify_requests_inner(inner: object | None) -> StorageErrorKind | None:
    """Map a wrapped ``requests`` exception onto a retryable kind."""
    if inner is None:
        return None
    try:
        import requests.exceptions as req_exc
    except ModuleNotFoundError:
        return None
    if isinstance(inner, req_exc.Timeout):
        return StorageErrorKind.TIMEOUT
    if isinstance(inner, req_exc.ConnectionError):
        return StorageErrorKind.CONNECTION_ERROR
    return None


def _classify_httpx_error(exc: BaseException) -> StorageError | None:
    """Classify ``httpx`` errors if httpx is installed."""
    try:
        import httpx
    except ModuleNotFoundError:
        return None

    if isinstance(exc, httpx.TimeoutException):
        return RetryableStorageError(f"httpx timeout: {exc}", kind=StorageErrorKind.TIMEOUT)
    if isinstance(exc, httpx.ConnectError | httpx.NetworkError):
        return RetryableStorageError(
            f"httpx connection error: {exc}",
            kind=StorageErrorKind.CONNECTION_ERROR,
        )
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code
        if status == _HTTP_TOO_MANY_REQUESTS:
            return RetryableStorageError(
                f"httpx throttled (HTTP {status}): {exc}",
                kind=StorageErrorKind.THROTTLED,
            )
        if _HTTP_SERVER_ERROR_FLOOR <= status <= _HTTP_SERVER_ERROR_CEILING:
            return RetryableStorageError(
                f"httpx server error (HTTP {status}): {exc}",
                kind=StorageErrorKind.SERVER_ERROR,
            )
        return NonRetryableStorageError(f"httpx client error (HTTP {status}): {exc}", kind=None)
    return None


def classify_oss_upload_error(exc: BaseException) -> StorageError:
    """Classify an OSS upload exception into a failover-aware wrapper.

    The function returns the wrapper but does NOT raise; callers
    decide whether to raise the wrapper directly or attach it to a
    higher-level :class:`ProviderException`.

    Classification order:

    1. :class:`ConfigurationException` → non-retryable.
    2. ``oss2.exceptions`` errors → see :func:`_classify_oss2_error`.
    3. ``httpx`` errors → see :func:`_classify_httpx_error`.
    4. Anything else → non-retryable (conservative default; an
       unknown error type might silently mask a config bug if we
       retried it on every bucket).
    """
    if isinstance(exc, StorageError):
        # Already classified — keep the original kind so log fields
        # do not drift between layers.
        return exc

    if isinstance(exc, ConfigurationException):
        return NonRetryableStorageError(f"configuration error: {exc}", kind=None)

    classified = _classify_oss2_error(exc)
    if classified is not None:
        return classified

    classified = _classify_httpx_error(exc)
    if classified is not None:
        return classified

    return NonRetryableStorageError(
        f"unclassified storage error ({type(exc).__name__}): {exc}",
        kind=None,
    )


__all__ = [
    "NonRetryableStorageError",
    "RetryableStorageError",
    "StorageError",
    "classify_oss_upload_error",
]
