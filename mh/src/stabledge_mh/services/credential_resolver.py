"""Resolve public or dedicated credentials after one shared access decision."""

from __future__ import annotations

from datetime import datetime

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.services.api_key_selector import ApiKeySelector
from stabledge_mh.services.dedicated_access_guard import DedicatedAccessGuard
from stabledge_mh.services.model_registry_service import RegisteredModel
from stabledge_mh.services.provider_endpoint_url_resolver import ProviderEndpoint


class CredentialResolver:
    def __init__(
        self,
        selector: ApiKeySelector,
        access_guard: DedicatedAccessGuard,
    ) -> None:
        self._selector = selector
        self._access_guard = access_guard

    async def resolve(
        self,
        model: RegisteredModel,
        *,
        company_uuid: str | None,
        endpoint: ProviderEndpoint | None,
        at_utc: datetime | None = None,
    ) -> list[ProviderCredential]:
        await self._access_guard.authorize(
            model,
            company_uuid=company_uuid,
            at_utc=at_utc,
        )
        credentials = await self._selector.select_keys(
            model.provider,
            endpoint=endpoint,
            runtime=model.runtime,
            api_pool_uuid=model.api_pool_uuid,
        )
        if model.api_pool_uuid:
            for credential in credentials:
                if credential.provider != model.provider or (credential.runtime or None) != (
                    model.runtime or None
                ):
                    raise ProviderException(
                        message="dedicated credential provider/runtime mismatch",
                        code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
                        status_code=503,
                    )
        return credentials


__all__ = ["CredentialResolver"]
