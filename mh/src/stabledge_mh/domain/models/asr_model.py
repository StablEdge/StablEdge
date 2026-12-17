"""Domain models of the multi-engine ASR model registry.

A model is visible when its YAML declaration (capabilities, default
parameters, limits) and at least one active ``multimedia_models`` row
(``domain='audio'``) agree on ``(model_id, provider, provider_model)``.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from types import MappingProxyType
from typing import TypeAlias

from stabledge_mh.config.asr_constants import ASR_BYTES_PER_MB
from stabledge_mh.domain.enums.asr_task_type_enum import AsrTaskTypeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.models.provider_credential import ProviderCredential

# YAML ``capabilities`` value -> recognition route it enables.
ASR_CAPABILITY_TASK_TYPES: Mapping[str, AsrTaskTypeEnum] = MappingProxyType(
    {
        "asr_text": AsrTaskTypeEnum.TEXT,
        "asr_text_spk": AsrTaskTypeEnum.TEXT_SPK,
        "asr_text_spk_time": AsrTaskTypeEnum.TEXT_SPK_TIME,
    }
)

# Scalar sent as one multipart form field (``bool`` -> ``"true"`` / ``"false"``).
AsrParamValue: TypeAlias = str | int | float | bool


@dataclass(frozen=True, slots=True)
class AsrModelConstraints:
    """Per-model input limits declared in YAML; ``None`` means not declared.

    :ivar formats: lower-cased suffixes with the leading dot (``".wav"``).
    """

    max_file_size_mb: int | None = None
    max_duration_seconds: float | None = None
    formats: frozenset[str] | None = None

    @property
    def max_file_size_bytes(self) -> int | None:
        """``max_file_size_mb`` in bytes."""
        if self.max_file_size_mb is None:
            return None
        return self.max_file_size_mb * ASR_BYTES_PER_MB

    @property
    def is_empty(self) -> bool:
        """No limit is declared."""
        return (
            self.max_file_size_mb is None
            and self.max_duration_seconds is None
            and self.formats is None
        )


@dataclass(frozen=True, slots=True)
class AsrModelFeatures:
    """Result features a model declares in YAML ``features``; undeclared = ``False``.

    Callers decide what to offer from this declaration, never from model names.

    :ivar diarization: results can tell speakers apart.
    :ivar segment_timestamps: results carry per-sentence start / end times.
    """

    diarization: bool = False
    segment_timestamps: bool = False


@dataclass(frozen=True, slots=True)
class AsrModelSpec:
    """One YAML model declaration (``app/providers/asr/<provider>/models/*.yaml``).

    :ivar capabilities: declared capability strings, in file order.
    :ivar requires_company_allowlist: only companies listed in a row's
        ``extra_config.allowed_company_uuids`` may use that row.
    """

    model_id: str
    provider: ProviderEnum
    provider_model: str
    capabilities: tuple[str, ...]
    default_params: Mapping[str, AsrParamValue] = field(default_factory=dict)
    constraints: AsrModelConstraints = field(default_factory=AsrModelConstraints)
    notes: str | None = None
    requires_company_allowlist: bool = False
    features: AsrModelFeatures = field(default_factory=AsrModelFeatures)

    @property
    def task_types(self) -> frozenset[AsrTaskTypeEnum]:
        """Recognition routes this model serves."""
        return frozenset(ASR_CAPABILITY_TASK_TYPES[item] for item in self.capabilities)


@dataclass(frozen=True, slots=True)
class AsrModelConfig:
    """A callable model: YAML declaration merged with its SQL rows.

    :ivar timeout_seconds: read timeout of the preferred row (shown by
        ``GET /v1/asr/models``); each call uses its own row's timeout.
    :ivar concurrency: size of this process's gate for the model, the sum over
        all usable rows.
    """

    spec: AsrModelSpec
    timeout_seconds: float
    concurrency: int

    @property
    def model_id(self) -> str:
        """Public model id (the caller's ``model`` form field)."""
        return self.spec.model_id

    @property
    def provider(self) -> ProviderEnum:
        """Provider whose adapter serves the model."""
        return self.spec.provider

    @property
    def provider_model(self) -> str:
        """Upstream model name (``model`` field of OpenAI-compatible calls)."""
        return self.spec.provider_model

    @property
    def task_types(self) -> frozenset[AsrTaskTypeEnum]:
        """Recognition routes this model serves."""
        return self.spec.task_types

    @property
    def default_params(self) -> Mapping[str, AsrParamValue]:
        """Upstream form fields declared in YAML."""
        return self.spec.default_params

    @property
    def constraints(self) -> AsrModelConstraints:
        """Input limits checked at submit time."""
        return self.spec.constraints


@dataclass(frozen=True, slots=True)
class AsrUpstreamRow:
    """One upstream row chosen by the credential selector.

    :ivar credential: address, key and ``key_id`` (row uuid) of the row.
    :ivar timeout_seconds: read timeout of a call on this row.
    :ivar concurrency: this process's concurrent calls allowed on this row.
    """

    credential: ProviderCredential
    timeout_seconds: float
    concurrency: int

    @property
    def key_id(self) -> str:
        """Row identity used for slots and logs (never the key itself)."""
        return self.credential.key_id


__all__ = [
    "ASR_CAPABILITY_TASK_TYPES",
    "AsrModelConfig",
    "AsrModelConstraints",
    "AsrModelFeatures",
    "AsrModelSpec",
    "AsrParamValue",
    "AsrUpstreamRow",
]
