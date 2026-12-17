# Define project base exception type
from typing import Any


class AppBaseException(Exception):
    def __init__(
        self,
        code: str,
        message: str,
        status_code: int | None = None,
        upstream_error: dict[str, Any] | None = None,
    ) -> None:
        """
        Base type for application errors surfaced to HTTP clients.

        :param code: machine-readable error code (often an enum value string).
        :param message: human-readable explanation.
        :param status_code: optional HTTP status override; may be inferred later.
        :param upstream_error: optional provider-native error details for diagnostics.
        """
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.upstream_error = upstream_error
