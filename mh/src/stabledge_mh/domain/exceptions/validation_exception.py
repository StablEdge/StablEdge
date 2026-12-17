# Define validation exception for parameters and business rules
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException


class ValidationException(AppBaseException):
    def __init__(
        self,
        message: str,
        code: ErrorCodeEnum = ErrorCodeEnum.VALIDATION_ERROR,
        status_code: int | None = None,
    ) -> None:
        """
        Raised for invalid input, unknown models, or unsupported routing.

        :param message: validation explanation for the client.
        :param code: domain error code (defaults to ``VALIDATION_ERROR``).
        :param status_code: optional HTTP status for API responses.
        """
        super().__init__(code=code.value, message=message, status_code=status_code)
