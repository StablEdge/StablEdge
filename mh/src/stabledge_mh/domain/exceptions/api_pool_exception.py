"""Domain exceptions for the dedicated API pool surface (migration 038).

These map onto the dedicated ``ErrorCodeEnum`` members so the admin
CRUD APIs and the request-pipeline access guard never raise a bare
``HTTPException``; :mod:`app.api.error_handlers` translates the codes to
HTTP 404 / 409 / 403 respectively. Keeping the exceptions in the domain
layer lets application services and repositories signal the failure
without importing FastAPI.
"""

from __future__ import annotations

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException


class ApiPoolNotFoundError(AppBaseException):
    """Raised when a pool / key / assignment lookup misses (HTTP 404)."""

    def __init__(self, message: str) -> None:
        super().__init__(
            code=ErrorCodeEnum.API_POOL_NOT_FOUND.value,
            message=message,
            status_code=404,
        )


class ApiPoolConflictError(AppBaseException):
    """Raised on a duplicate natural-key insert (HTTP 409).

    Covers a duplicate ``pool_code`` / ``key_id`` / ``(company_uuid,
    pool_uuid)`` so the operator gets a precise 409 instead of a raw
    integrity error.
    """

    def __init__(self, message: str) -> None:
        super().__init__(
            code=ErrorCodeEnum.API_POOL_CONFLICT.value,
            message=message,
            status_code=409,
        )


class ApiPoolAccessDeniedError(AppBaseException):
    """Raised when a company calls a dedicated model it is not assigned to.

    Surfaced by the ``/v1/messages`` access guard (HTTP 403). The
    message intentionally avoids leaking which other companies hold the
    assignment.
    """

    def __init__(self, message: str) -> None:
        super().__init__(
            code=ErrorCodeEnum.API_POOL_ACCESS_DENIED.value,
            message=message,
            status_code=403,
        )
