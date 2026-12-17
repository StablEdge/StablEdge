from stabledge_mh.config.constants import CAPABILITY_NOT_IMPLEMENTED_MESSAGE
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException


class CapabilityNotImplementedException(AppBaseException):
    """Raised by routes whose capability has not been implemented yet.

    Used by stub routes such as ``POST /v1/image/edits`` and
    ``POST /v1/image/vision``. The error is
    deliberately distinct from ``MODEL_NOT_FOUND`` /
    ``PROVIDER_KEY_UNAVAILABLE`` so callers do not waste effort
    swapping models or rotating keys: the route exists, but the hub
    capability link is not yet wired through to a provider adapter.

    Mapped to HTTP 501 in ``app/api/error_handlers.py``. The message is
    fixed (``CAPABILITY_NOT_IMPLEMENTED_MESSAGE``) so that any drift
    between routes is impossible.
    """

    def __init__(self, message: str | None = None) -> None:
        """
        :param message: optional override; defaults to the canonical
            fixed message declared in ``app.config.constants``.
        """
        super().__init__(
            code=ErrorCodeEnum.CAPABILITY_NOT_IMPLEMENTED.value,
            message=message or CAPABILITY_NOT_IMPLEMENTED_MESSAGE,
            status_code=501,
        )
