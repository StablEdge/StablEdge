from collections.abc import Mapping
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException


class RetryableProviderException(AppBaseException):
    def __init__(
        self,
        message: str,
        code: ErrorCodeEnum = ErrorCodeEnum.PROVIDER_CALL_FAILED,
        status_code: int | None = None,
        upstream_error: dict[str, Any] | None = None,
        *,
        usage: Mapping[str, Any] | None = None,
    ) -> None:
        """
        Provider failure that may succeed on retry with another key or attempt.

        :param message: upstream or adapter error detail.
        :param code: categorized provider error code.
        :param status_code: optional HTTP status if mapped to a response.
        :param upstream_error: optional provider-native error details for diagnostics.
        :param usage: usage of upstream calls this attempt already paid for
            (for example earlier adapter-internal tool rounds) before failing;
            the service records it as a failed usage row (P-019).
        """
        super().__init__(
            code=code.value,
            message=message,
            status_code=status_code,
            upstream_error=upstream_error,
        )
        self.usage: Mapping[str, Any] | None = usage


class NonRetryableProviderException(AppBaseException):
    def __init__(
        self,
        message: str,
        code: ErrorCodeEnum = ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        status_code: int | None = None,
        upstream_error: dict[str, Any] | None = None,
        *,
        usage: Mapping[str, Any] | None = None,
    ) -> None:
        """
        Provider failure that should not trigger further retries for the same payload.

        :param message: upstream or adapter error detail.
        :param code: categorized provider error code.
        :param status_code: optional HTTP status if mapped to a response.
        :param upstream_error: optional provider-native error details for diagnostics.
        :param usage: normalized usage when the upstream already answered 2xx
            with a usage block but the gateway rejects the answer (for example
            empty output). The service records it as a failed usage row so the
            upstream cost is not lost (P-019).
        """
        super().__init__(
            code=code.value,
            message=message,
            status_code=status_code,
            upstream_error=upstream_error,
        )
        self.usage: Mapping[str, Any] | None = usage


class ProviderQuotaExhaustedException(NonRetryableProviderException):
    """Every failover candidate reported an exhausted quota / balance.

    Internally the per-key ``PROVIDER_QUOTA_EXHAUSTED`` failure is a
    ``RetryableProviderException`` (so failover tries the next key); once no
    candidate is left the gateway raises this non-retryable form so callers
    are told not to retry: HTTP 503 and ``retryable=false`` on stream error
    frames. ``upstream_status_code`` keeps the upstream HTTP status (e.g. 402)
    for the stream frame's ``status_code`` field; ``status_code`` is the
    gateway-facing 503.
    """

    def __init__(
        self,
        message: str,
        *,
        upstream_status_code: int | None = None,
        upstream_error: dict[str, Any] | None = None,
    ) -> None:
        """
        :param message: upstream or adapter error detail of the last attempt.
        :param upstream_status_code: HTTP status the upstream answered with, if known.
        :param upstream_error: provider-native error details of the last attempt.
        """
        super().__init__(
            message=message,
            code=ErrorCodeEnum.PROVIDER_QUOTA_EXHAUSTED,
            status_code=503,
            upstream_error=upstream_error,
        )
        self.upstream_status_code = upstream_status_code


class ContextLengthExceededException(NonRetryableProviderException):
    """The upstream rejected the request: its input exceeds the context window.

    Built by the application layer from any provider failure that the generic
    rules of ``app/providers/llm/context_length_policy.py`` recognise, before
    key failover runs, so the same oversized payload is never sent to another
    key. Always ``CONTEXT_LENGTH_EXCEEDED`` / HTTP 400 / not retryable.
    """

    def __init__(
        self,
        message: str,
        *,
        upstream_error: dict[str, Any] | None = None,
        usage: Mapping[str, Any] | None = None,
    ) -> None:
        """
        :param message: upstream error detail of the rejected attempt.
        :param upstream_error: upstream payload plus the diagnostic keys
            ``original_error_code`` / ``context_window_tokens`` /
            ``estimated_tokens`` / ``model`` (each only when known).
        :param usage: usage the rejected attempt already paid for, if any.
        """
        super().__init__(
            message=message,
            code=ErrorCodeEnum.CONTEXT_LENGTH_EXCEEDED,
            status_code=400,
            upstream_error=upstream_error,
            usage=usage,
        )


class ProviderTimeoutException(NonRetryableProviderException):
    """Upstream call that may already have been delivered (and billed).

    Raised for read / write timeouts, remote protocol errors and when the
    per-call total budget expires. Subclasses the non-retryable exception
    so the credential failover loop stops instead of trying another key:
    the upstream may still be generating (and charging for) the first
    request. Always ``PROVIDER_TIMEOUT`` / HTTP 504.
    """

    upstream_may_have_billed: bool = True

    def __init__(
        self,
        message: str,
        *,
        elapsed_seconds: float | None = None,
        timeout_seconds: float | None = None,
        upstream_error: dict[str, Any] | None = None,
    ) -> None:
        """
        :param message: internal diagnostic detail (never returned to callers).
        :param elapsed_seconds: wall-clock seconds spent on the failed call.
        :param timeout_seconds: configured per-call budget in seconds.
        :param upstream_error: optional transport diagnostics (exception type).
        """
        super().__init__(
            message=message,
            code=ErrorCodeEnum.PROVIDER_TIMEOUT,
            status_code=504,
            upstream_error=upstream_error,
        )
        self.elapsed_seconds = elapsed_seconds
        self.timeout_seconds = timeout_seconds
