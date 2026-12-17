"""Single fail-closed access guard for every text protocol."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import TYPE_CHECKING, Never

from stabledge_mh.config.constants import API_POOL_STATUS_ACTIVE
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.api_pool_exception import ApiPoolAccessDeniedError
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.repo.api_pool_repository import (
    ApiPoolRepository,
    CompanyApiPoolAssignmentRecord,
)

if TYPE_CHECKING:
    from stabledge_mh.services.model_registry_service import RegisteredModel


class DedicatedAccessGuard:
    def __init__(self, repository: ApiPoolRepository | None) -> None:
        self._repository = repository

    async def authorize(
        self,
        model: RegisteredModel,
        *,
        company_uuid: str | None,
        at_utc: datetime | None = None,
    ) -> None:
        pool_uuid = (model.api_pool_uuid or "").strip() or None
        if pool_uuid is None:
            return
        if not company_uuid:
            raise ApiPoolAccessDeniedError(
                f"model {model.model_id} is dedicated; X-Company-UUID is required"
            )
        repository = self._repository
        if repository is None:
            raise ApiPoolAccessDeniedError(
                f"dedicated model {model.model_id} cannot be served: "
                "access control is not configured"
            )
        pool = await repository.get_pool_by_uuid(pool_uuid)
        if pool is None:
            self._unavailable("dedicated pool does not exist")
        if pool.status != API_POOL_STATUS_ACTIVE:
            self._unavailable("dedicated pool is inactive")
        if pool.provider != model.provider.value or (pool.runtime or None) != (
            model.runtime or None
        ):
            self._unavailable("dedicated pool provider/runtime mismatch")
        assignment = await repository.get_assignment(
            company_uuid=company_uuid,
            pool_uuid=pool_uuid,
        )
        if not _assignment_is_effective(assignment, at_utc or datetime.now(timezone.utc)):
            raise ApiPoolAccessDeniedError(
                f"company is not assigned to dedicated model {model.model_id}"
            )
        keys = await repository.list_keys_by_pool(pool_uuid, include_inactive=False)
        if not keys:
            self._unavailable("dedicated pool has no active key")
        for key in keys:
            if key.provider != pool.provider or (key.runtime or None) != (pool.runtime or None):
                self._unavailable("dedicated key provider/runtime mismatch")

    @staticmethod
    def _unavailable(message: str) -> Never:
        raise ProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            status_code=503,
        )


def _assignment_is_effective(
    assignment: CompanyApiPoolAssignmentRecord | None,
    at_utc: datetime,
) -> bool:
    if assignment is None or assignment.status != API_POOL_STATUS_ACTIVE:
        return False
    return (assignment.effective_from is None or assignment.effective_from <= at_utc) and (
        assignment.effective_to is None or assignment.effective_to > at_utc
    )


__all__ = ["DedicatedAccessGuard"]
