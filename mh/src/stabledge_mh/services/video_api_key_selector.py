"""SQL-backed API key selector for the Video domain."""

from __future__ import annotations

from typing import Protocol

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.repo.multimedia_model_repository import (
    MultimediaModelRecord,
    MultimediaModelRepository,
)

_VIDEO_DOMAIN = "video"
_VIDEO_KEY_ID_PATTERN = "{provider}_video_{index}"


class VideoApiKeySelector(Protocol):
    """Protocol for selecting video-provider API credentials."""

    async def select_keys(
        self,
        provider: ProviderEnum,
        *,
        model_id: str | None = None,
        provider_model_name: str | None = None,
    ) -> list[ProviderCredential]:
        """Return active credentials for one Video provider."""
        ...


class SqlVideoApiKeySelector(VideoApiKeySelector):
    """Resolve Video provider credentials from ``multimedia_models``."""

    def __init__(self, repository: MultimediaModelRepository) -> None:
        self._repository = repository

    async def select_keys(
        self,
        provider: ProviderEnum,
        *,
        model_id: str | None = None,
        provider_model_name: str | None = None,
    ) -> list[ProviderCredential]:
        if model_id is None:
            rows = await self._repository.list_active_for_provider(
                provider=provider.value,
                domain=_VIDEO_DOMAIN,
            )
        else:
            rows = await self._repository.list_active_for_model(
                model_id=model_id,
                domain=_VIDEO_DOMAIN,
            )
            rows = [
                row
                for row in rows
                if row.provider == provider.value
                and (provider_model_name is None or row.provider_model_name == provider_model_name)
            ]
        credentials = _records_to_credentials(provider=provider, rows=rows)
        if not credentials:
            raise ProviderException(
                message=(
                    f"no active video api keys for provider: {provider.value}"
                    + (f" model_id={model_id}" if model_id else "")
                ),
                code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            )
        return credentials


def _records_to_credentials(
    *,
    provider: ProviderEnum,
    rows: list[MultimediaModelRecord],
) -> list[ProviderCredential]:
    credentials: list[ProviderCredential] = []
    for row in rows:
        if not row.api_key_ciphertext:
            continue
        if row.endpoint_kind != "video_generation":
            continue
        credentials.append(
            ProviderCredential(
                provider=provider,
                api_key=row.api_key_ciphertext,
                priority=row.priority,
                key_id=_VIDEO_KEY_ID_PATTERN.format(
                    provider=provider.value,
                    index=len(credentials),
                ),
                base_url=(row.base_url or "").strip(),
                extra_config=dict(row.extra_config or {}),
            )
        )
    return credentials


__all__ = ["SqlVideoApiKeySelector", "VideoApiKeySelector"]
