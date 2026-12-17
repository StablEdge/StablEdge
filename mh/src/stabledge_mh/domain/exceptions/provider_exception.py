# Define Provider call related exception
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException


class ProviderException(AppBaseException):
    def __init__(
        self,
        message: str,
        code: ErrorCodeEnum = ErrorCodeEnum.PROVIDER_CALL_FAILED,
        status_code: int | None = None,
        upstream_error: dict[str, Any] | None = None,
    ) -> None:
        """
        Raised when an upstream provider call fails or cannot be attempted.

        :param message: error detail from the gateway or provider.
        :param code: domain error code categorizing the failure.
        :param status_code: optional HTTP status for API responses.
        :param upstream_error: optional provider-native error details for diagnostics.
        """
        super().__init__(
            code=code.value,
            message=message,
            status_code=status_code,
            upstream_error=upstream_error,
        )
