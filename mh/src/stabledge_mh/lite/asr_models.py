"""Voice models of ``config.yaml`` as the server ASR registry and credential selector.

The server resolves a model from its YAML declaration plus ``multimedia_models``
rows; the Me core has one ``models[]`` entry (modality ``voice``) on one
``providers[]`` entry whose ``type`` is a voice catalogue row
(:mod:`app.lite.voice_types`). Each enabled key of the provider becomes one
upstream row, so key failover works as on the server; a keyless provider
(``auth_style: none``) is one row without a key.

A model is callable when it and its provider are enabled, the provider type
is a voice type and the provider has a base URL. The default model (used
when a submit names none) is the first callable model in file order.
"""

from __future__ import annotations

from dataclasses import dataclass

from stabledge_mh.config.asr_constants import ASR_MODEL_NOT_CONFIGURED_MESSAGE
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.configuration_exception import ConfigurationException
from stabledge_mh.domain.models.asr_model import (
    ASR_CAPABILITY_TASK_TYPES,
    AsrModelConfig,
    AsrModelSpec,
    AsrUpstreamRow,
)
from stabledge_mh.lite.config_model import LiteConfig, LiteModelEntry, LiteProviderEntry
from stabledge_mh.lite.config_store import ConfigStore
from stabledge_mh.lite.constants import MODALITY_VOICE
from stabledge_mh.lite.registry import LiteCredentialResolver, OriginNotTrustedError, effective_base_url
from stabledge_mh.lite.voice_types import (
    CAPABILITY_ORDER,
    VoiceTypeSpec,
    asr_model_spec,
    model_concurrency,
    model_timeout_seconds,
    voice_type_spec,
)
from stabledge_mh.services.sql_asr_model_registry_service import model_not_found


@dataclass(frozen=True, slots=True)
class VoiceModelBinding:
    """One callable voice model with the entries it came from."""

    entry: LiteModelEntry
    provider: LiteProviderEntry
    type_spec: VoiceTypeSpec
    config: AsrModelConfig

    @property
    def modes(self) -> list[str]:
        """Submit routes (task type values) the model serves, in canonical order."""
        declared = set(self.config.spec.capabilities)
        return [
            ASR_CAPABILITY_TASK_TYPES[item].value for item in CAPABILITY_ORDER if item in declared
        ]


def voice_binding(config: LiteConfig, entry: LiteModelEntry) -> VoiceModelBinding | None:
    """The callable form of ``entry``; ``None`` when it cannot be called now."""
    if entry.modality != MODALITY_VOICE or not entry.enabled:
        return None
    provider = config.provider(entry.provider)
    if provider is None or not provider.enabled or not effective_base_url(provider):
        return None
    type_spec = voice_type_spec(provider.type)
    if type_spec is None:
        return None
    spec = asr_model_spec(entry, type_spec)
    if not spec.capabilities:
        return None
    return VoiceModelBinding(
        entry=entry,
        provider=provider,
        type_spec=type_spec,
        config=AsrModelConfig(
            spec=spec,
            timeout_seconds=model_timeout_seconds(entry, provider.timeout_seconds),
            concurrency=model_concurrency(entry),
        ),
    )


def voice_bindings(config: LiteConfig) -> list[VoiceModelBinding]:
    """Every callable voice model, in file order."""
    result: list[VoiceModelBinding] = []
    for entry in config.models:
        binding = voice_binding(config, entry)
        if binding is not None:
            result.append(binding)
    return result


class LiteAsrModelRegistry:
    """:class:`AsrModelRegistry` over ``config.yaml`` (re-read on every call)."""

    def __init__(self, store: ConfigStore) -> None:
        self._store = store

    def bindings(self) -> list[VoiceModelBinding]:
        return voice_bindings(self._store.current)

    def default_model_id(self) -> str | None:
        bindings = self.bindings()
        return bindings[0].entry.model_id if bindings else None

    async def get_model_config(self, model_id: str, *, company_uuid: str | None) -> AsrModelConfig:
        config = self._store.current
        entry = config.model(model_id)
        binding = voice_binding(config, entry) if entry is not None else None
        if binding is None:
            raise model_not_found(model_id)
        return binding.config

    async def list_available_models(self) -> list[AsrModelConfig]:
        return [binding.config for binding in self.bindings()]

    def list_provider_models(self) -> list[AsrModelSpec]:
        """The server's YAML catalogue has no counterpart: the user declares models."""
        return []

    def find_spec(
        self, *, model_id: str, provider: str, provider_model: str
    ) -> AsrModelSpec | None:
        return None


@dataclass(frozen=True, slots=True)
class _VoiceTarget:
    """Credential stamp of a voice row: the adapter key, no LLM runtime."""

    provider: ProviderEnum
    runtime: str | None = None


class LiteAsrCredentialSelector:
    """:class:`AsrCredentialSelector`: the provider's keys under the trust rule."""

    def __init__(self, store: ConfigStore, resolver: LiteCredentialResolver) -> None:
        self._store = store
        self._resolver = resolver

    async def select(
        self, model: AsrModelConfig, *, company_uuid: str | None
    ) -> list[AsrUpstreamRow]:
        """Rows to try, lowest key priority first.

        :raises OriginNotTrustedError: every key with a secret waits for the
            user to approve the provider's address.
        :raises ConfigurationException: the model has no usable address or key.
        """
        config = self._store.current
        entry = config.model(model.model_id)
        binding = voice_binding(config, entry) if entry is not None else None
        if binding is None:
            raise ConfigurationException(
                ASR_MODEL_NOT_CONFIGURED_MESSAGE.format(model_id=model.model_id)
            )
        credentials, blocked = self._resolver.credentials_for(
            binding.provider, _VoiceTarget(provider=binding.type_spec.provider)
        )
        if not credentials:
            if blocked:
                raise OriginNotTrustedError(binding.provider.id, blocked)
            raise ConfigurationException(
                ASR_MODEL_NOT_CONFIGURED_MESSAGE.format(model_id=model.model_id)
            )
        timeout = binding.config.timeout_seconds
        concurrency = binding.config.concurrency
        return [
            AsrUpstreamRow(credential=credential, timeout_seconds=timeout, concurrency=concurrency)
            for credential in sorted(credentials, key=lambda item: item.priority)
        ]


__all__ = [
    "LiteAsrCredentialSelector",
    "LiteAsrModelRegistry",
    "VoiceModelBinding",
    "voice_binding",
    "voice_bindings",
]
