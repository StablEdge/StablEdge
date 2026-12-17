"""ASR model registry: YAML declarations merged with ``multimedia_models`` rows.

A model is callable when its YAML exists and at least one active row
(``domain='audio'``, ``endpoint_kind='asr_transcription'``, non-empty
``base_url``) matches its ``(model_id, provider, provider_model)``.
``funasr`` without any such
row (none written, all inactive or all mismatching) falls back to
``ASR_FUNASR_BASE_URL`` so existing deployments keep working; whether
that variable is set is the credential selector's call.

Models whose YAML sets ``requires_company_allowlist`` only expose the rows
whose ``extra_config.allowed_company_uuids`` lists the caller's company.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable
from typing import Protocol

from fastapi import status

from stabledge_mh.config.asr_constants import (
    ASR_DEFAULT_ENDPOINT_CONCURRENCY,
    ASR_DEFAULT_MODEL_ID,
    ASR_ENDPOINT_KIND,
    ASR_EXTRA_CONFIG_ALLOWED_COMPANIES_KEY,
    ASR_EXTRA_CONFIG_TIMEOUT_KEY,
    ASR_MODEL_DOMAIN,
    ASR_MODEL_NOT_FOUND_MESSAGE,
    ASR_TASK_LOGGER,
)
from stabledge_mh.config.constants import DEFAULT_MULTIMEDIA_STATUS
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.asr_model import AsrModelConfig, AsrModelSpec
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.repo.multimedia_model_repository import MultimediaModelRecord, MultimediaModelRepository
from stabledge_mh.services.yaml_asr_model_loader import YamlAsrModelLoader

logger = get_logger(ASR_TASK_LOGGER)


class AsrModelRegistry(Protocol):
    """Resolve ASR models for submission and the catalog APIs."""

    async def get_model_config(self, model_id: str, *, company_uuid: str | None) -> AsrModelConfig:
        """Model ``model_id`` callable by ``company_uuid``; 404 ``MODEL_NOT_FOUND`` otherwise.

        ``company_uuid=None`` (calls without an identity) accepts any row
        with a non-empty allow-list.
        """
        ...

    async def list_available_models(self) -> list[AsrModelConfig]:
        """Every callable model (``GET /v1/asr/models``)."""
        ...

    def list_provider_models(self) -> list[AsrModelSpec]:
        """The whole YAML catalog (``GET /v1/asr/provider_models``)."""
        ...

    def find_spec(
        self, *, model_id: str, provider: str, provider_model: str
    ) -> AsrModelSpec | None:
        """YAML declaration with exactly this identity, else ``None``."""
        ...


def model_not_found(model_id: str) -> ValidationException:
    """404 for an unknown or unconfigured model."""
    return ValidationException(
        ASR_MODEL_NOT_FOUND_MESSAGE.format(model_id=model_id),
        code=ErrorCodeEnum.MODEL_NOT_FOUND,
        status_code=status.HTTP_404_NOT_FOUND,
    )


def _matches(row: MultimediaModelRecord, spec: AsrModelSpec) -> bool:
    return (
        row.endpoint_kind == ASR_ENDPOINT_KIND
        and row.provider == spec.provider.value
        and row.provider_model_name == spec.provider_model
    )


def usable_asr_rows(
    rows: Iterable[MultimediaModelRecord], spec: AsrModelSpec
) -> list[MultimediaModelRecord]:
    """Active rows of ``spec`` with an address, in failover order.

    Rows that disagree with the YAML identity or lack ``base_url`` are skipped
    with a warning (uuid / model id only, never the key). Order: ``priority``
    ascending, ``weight`` descending, ``id`` ascending (same as the repository).
    """
    selected: list[MultimediaModelRecord] = []
    for row in rows:
        if row.status != DEFAULT_MULTIMEDIA_STATUS or row.model_id != spec.model_id:
            continue
        if not _matches(row, spec):
            logger.warning(
                "asr model row ignored, not matching YAML uuid=%s model_id=%s provider=%s "
                "provider_model=%s endpoint_kind=%s",
                row.uuid,
                row.model_id,
                row.provider,
                row.provider_model_name,
                row.endpoint_kind,
            )
            continue
        if not (row.base_url or "").strip():
            logger.warning(
                "asr model row ignored, empty base_url uuid=%s model_id=%s",
                row.uuid,
                row.model_id,
            )
            continue
        selected.append(row)
    return sorted(selected, key=lambda row: (row.priority, -row.weight, row.id))


def row_timeout_seconds(row: MultimediaModelRecord, default: float) -> float:
    """Read timeout of ``row``: positive ``extra_config.timeout_seconds``, else ``default``."""
    value = (row.extra_config or {}).get(ASR_EXTRA_CONFIG_TIMEOUT_KEY)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value <= 0:
        return default
    return float(value)


def row_concurrency(row: MultimediaModelRecord) -> int:
    """Concurrent calls of ``row`` per process: ``max_concurrency``, else the default 3."""
    return row.max_concurrency or ASR_DEFAULT_ENDPOINT_CONCURRENCY


def _canonical_uuid(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        return str(uuid.UUID(value.strip()))
    except ValueError:
        return None


def company_allowlist(value: object) -> frozenset[str] | None:
    """Canonical UUIDs of an ``allowed_company_uuids`` value; ``None`` when malformed.

    Well formed means a list of UUID strings (an empty list is valid and
    allows nobody).
    """
    if not isinstance(value, list):
        return None
    companies: set[str] = set()
    for item in value:
        company = _canonical_uuid(item)
        if company is None:
            return None
        companies.add(company)
    return frozenset(companies)


def _row_allows(row: MultimediaModelRecord, company_uuid: str | None) -> bool:
    allowlist = company_allowlist(
        (row.extra_config or {}).get(ASR_EXTRA_CONFIG_ALLOWED_COMPANIES_KEY, [])
    )
    if allowlist is None:
        logger.warning(
            "asr model row ignored, malformed %s uuid=%s model_id=%s",
            ASR_EXTRA_CONFIG_ALLOWED_COMPANIES_KEY,
            row.uuid,
            row.model_id,
        )
        return False
    if company_uuid is None:
        return bool(allowlist)
    return _canonical_uuid(company_uuid) in allowlist


def rows_for_company(
    rows: Iterable[MultimediaModelRecord], spec: AsrModelSpec, company_uuid: str | None
) -> list[MultimediaModelRecord]:
    """Rows of ``spec`` usable by ``company_uuid``, order kept.

    Without ``requires_company_allowlist`` every row is kept. Otherwise a row
    is kept when its allow-list contains the company; ``company_uuid=None``
    keeps the rows with a non-empty list. A missing list allows nobody; a
    malformed one makes the row unusable (warning with uuid / model id only).
    Rows hidden by a well-formed list are normal and not logged.
    """
    if not spec.requires_company_allowlist:
        return list(rows)
    return [row for row in rows if _row_allows(row, company_uuid)]


class SqlAsrModelRegistryService(AsrModelRegistry):
    """Registry over ``multimedia_models`` (``domain='audio'``) and the ASR YAML."""

    def __init__(
        self,
        *,
        repository: MultimediaModelRepository,
        yaml_loader: YamlAsrModelLoader,
        default_timeout_seconds: float,
        funasr_base_url: str,
        env_slots: int,
    ) -> None:
        """
        :param default_timeout_seconds: ``ASR_FUNASR_TIMEOUT_SECONDS``; used for
            rows without ``extra_config.timeout_seconds``.
        :param funasr_base_url: ``ASR_FUNASR_BASE_URL`` (env fallback of ``funasr``).
        :param env_slots: slots of the env-configured ``funasr``.
        """
        self._repository = repository
        self._yaml_loader = yaml_loader
        self._default_timeout_seconds = default_timeout_seconds
        self._funasr_base_url = funasr_base_url.strip()
        self._env_slots = env_slots

    async def get_model_config(self, model_id: str, *, company_uuid: str | None) -> AsrModelConfig:
        spec = self._yaml_loader.find(model_id)
        if spec is None:
            raise model_not_found(model_id)
        records = await self._repository.list_active_for_model(
            model_id=model_id, domain=ASR_MODEL_DOMAIN
        )
        rows = usable_asr_rows(records, spec)
        if not rows:
            if spec.model_id == ASR_DEFAULT_MODEL_ID:
                return self._env_config(spec)
            raise model_not_found(model_id)
        allowed = rows_for_company(rows, spec, company_uuid)
        if not allowed:
            # Same 404 as an unconfigured model: the allow-list is not disclosed.
            raise model_not_found(model_id)
        return self._config_from_rows(spec, preferred=allowed[0], rows=rows)

    async def list_available_models(self) -> list[AsrModelConfig]:
        records = await self._repository.list_all(domain=ASR_MODEL_DOMAIN)
        configs: list[AsrModelConfig] = []
        for spec in self._yaml_loader.load_all():
            rows = usable_asr_rows(records, spec)
            if not rows:
                if spec.model_id == ASR_DEFAULT_MODEL_ID and self._funasr_base_url:
                    configs.append(self._env_config(spec))
                continue
            allowed = rows_for_company(rows, spec, None)
            if allowed:
                configs.append(self._config_from_rows(spec, preferred=allowed[0], rows=rows))
        return configs

    def list_provider_models(self) -> list[AsrModelSpec]:
        return self._yaml_loader.load_all()

    def find_spec(
        self, *, model_id: str, provider: str, provider_model: str
    ) -> AsrModelSpec | None:
        spec = self._yaml_loader.find(model_id)
        if spec is None or spec.provider is not _provider_or_none(provider):
            return None
        return spec if spec.provider_model == provider_model else None

    def _config_from_rows(
        self,
        spec: AsrModelSpec,
        *,
        preferred: MultimediaModelRecord,
        rows: list[MultimediaModelRecord],
    ) -> AsrModelConfig:
        """Timeout of the caller's preferred row; gate = all usable rows."""
        return AsrModelConfig(
            spec=spec,
            timeout_seconds=row_timeout_seconds(preferred, self._default_timeout_seconds),
            concurrency=sum(row_concurrency(row) for row in rows),
        )

    def _env_config(self, spec: AsrModelSpec) -> AsrModelConfig:
        return AsrModelConfig(
            spec=spec, timeout_seconds=self._default_timeout_seconds, concurrency=self._env_slots
        )


def _provider_or_none(value: str) -> ProviderEnum | None:
    try:
        return ProviderEnum(value)
    except ValueError:
        return None


__all__ = [
    "AsrModelRegistry",
    "SqlAsrModelRegistryService",
    "company_allowlist",
    "model_not_found",
    "row_concurrency",
    "row_timeout_seconds",
    "rows_for_company",
    "usable_asr_rows",
]
