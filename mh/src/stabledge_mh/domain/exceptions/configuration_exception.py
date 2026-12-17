from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException


class ConfigurationException(AppBaseException):
    def __init__(self, message: str) -> None:
        """
        Raised when required configuration is missing or invalid at startup/runtime.

        :param message: description of the misconfiguration.
        """
        super().__init__(code=ErrorCodeEnum.CONFIG_ERROR.value, message=message)
