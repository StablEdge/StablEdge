"""Select the upstream rows (address + optional key) of one ASR model.

Rows come from ``multimedia_models`` in failover order. Unlike the video
selector, a row without a key is kept: self-hosted deployments may run
without ``--api-key``. ``funasr``
without usable rows uses ``ASR_FUNASR_BASE_URL``. Each row carries its own read
timeout and per-process concurrency; rows outside the caller's
company allow-list are dropped.
"""

from __future__ import annotations

from typing import Protocol

from stabledge_mh.config.asr_constants import (
    ASR_DEFAULT_MODEL_ID,
    ASR_ENV_CREDENTIAL_KEY_ID,
    ASR_FUNASR_NOT_CONFIGURED_MESSAGE,
    ASR_MODEL_DOMAIN,
    ASR_MODEL_NOT_CONFIGURED_MESSAGE,
)
from stabledge_mh.config.constants import DEFAULT_MULTIMEDIA_PRIORITY
from stabledge_mh.domain.exceptions.configuration_exception import ConfigurationException
from stabledge_mh.domain.models.asr_model import AsrModelConfig, AsrUpstreamRow
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.repo.multimedia_model_repository import MultimediaModelRecord, MultimediaModelRepository
from stabledge_mh.services.sql_asr_model_registry_service import (
    row_concurrency,
    row_timeout_seconds,
    rows_for_company,
    usable_asr_rows,
)


class AsrCredentialSelector(Protocol):
    """Return the rows to try for one model, most preferred first."""

    async def select(
        self, model: AsrModelConfig, *, company_uuid: str | None
    ) -> list[AsrUpstreamRow]:
        """At least one row usable by ``company_uuid`` (``None``: no identity).

        :raises ConfigurationException: the model has no usable address.
        """
        ...


def _credential(model: AsrModelConfig, row: MultimediaModelRecord) -> ProviderCredential:
    return ProviderCredential(
        provider=model.provider,
        api_key=row.api_key_ciphertext or "",
        priority=row.priority,
        key_id=row.uuid,
        base_url=(row.base_url or "").strip(),
        extra_config=dict(row.extra_config or {}),
    )


class SqlAsrCredentialSelector(AsrCredentialSelector):
    """Credentials of ``domain='audio'`` rows, plus the FunASR env fallback."""

    def __init__(
        self,
        *,
        repository: MultimediaModelRepository,
        funasr_base_url: str,
        default_timeout_seconds: float,
        env_slots: int,
    ) -> None:
        """
        :param funasr_base_url: ``ASR_FUNASR_BASE_URL``; used for ``funasr`` only
            when it has no usable row.
        :param default_timeout_seconds: ``ASR_FUNASR_TIMEOUT_SECONDS``; timeout of
            rows without ``extra_config.timeout_seconds`` and of the env row.
        :param env_slots: concurrency of the env row (``ASR_TASK_MAX_WORKERS``).
        """
        self._repository = repository
        self._funasr_base_url = funasr_base_url.strip()
        self._default_timeout_seconds = default_timeout_seconds
        self._env_slots = env_slots

    async def select(
        self, model: AsrModelConfig, *, company_uuid: str | None
    ) -> list[AsrUpstreamRow]:
        records = await self._repository.list_active_for_model(
            model_id=model.model_id, domain=ASR_MODEL_DOMAIN
        )
        rows = usable_asr_rows(records, model.spec)
        if rows:
            allowed = rows_for_company(rows, model.spec, company_uuid)
            if not allowed:
                raise ConfigurationException(
                    ASR_MODEL_NOT_CONFIGURED_MESSAGE.format(model_id=model.model_id)
                )
            return [self._upstream_row(model, row) for row in allowed]
        if model.model_id != ASR_DEFAULT_MODEL_ID:
            raise ConfigurationException(
                ASR_MODEL_NOT_CONFIGURED_MESSAGE.format(model_id=model.model_id)
            )
        if not self._funasr_base_url:
            raise ConfigurationException(ASR_FUNASR_NOT_CONFIGURED_MESSAGE)
        return [self._env_row(model)]

    def _upstream_row(self, model: AsrModelConfig, row: MultimediaModelRecord) -> AsrUpstreamRow:
        return AsrUpstreamRow(
            credential=_credential(model, row),
            timeout_seconds=row_timeout_seconds(row, self._default_timeout_seconds),
            concurrency=row_concurrency(row),
        )

    def _env_row(self, model: AsrModelConfig) -> AsrUpstreamRow:
        credential = ProviderCredential(
            provider=model.provider,
            api_key="",
            priority=DEFAULT_MULTIMEDIA_PRIORITY,
            key_id=ASR_ENV_CREDENTIAL_KEY_ID,
            base_url=self._funasr_base_url,
        )
        return AsrUpstreamRow(
            credential=credential,
            timeout_seconds=self._default_timeout_seconds,
            concurrency=self._env_slots,
        )


__all__ = ["AsrCredentialSelector", "SqlAsrCredentialSelector"]
