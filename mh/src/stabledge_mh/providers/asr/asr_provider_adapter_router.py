"""Provider -> ASR adapter dispatch table (assembled in ``asr_runtime``)."""

from __future__ import annotations

from collections.abc import Mapping
from types import MappingProxyType

from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.configuration_exception import ConfigurationException
from stabledge_mh.providers.asr.base_asr_adapter import BaseAsrAdapter


class AsrProviderAdapterRouter:
    """Return the adapter serving one ASR provider."""

    def __init__(self, adapters: Mapping[ProviderEnum, BaseAsrAdapter]) -> None:
        self._adapters: Mapping[ProviderEnum, BaseAsrAdapter] = MappingProxyType(dict(adapters))

    @property
    def providers(self) -> frozenset[ProviderEnum]:
        """Providers that have an adapter."""
        return frozenset(self._adapters)

    def route(self, provider: ProviderEnum) -> BaseAsrAdapter:
        """Adapter of ``provider``.

        :raises ConfigurationException: no adapter is assembled for it.
        """
        adapter = self._adapters.get(provider)
        if adapter is None:
            raise ConfigurationException(f"语音识别 provider {provider.value} 没有可用的 Adapter")
        return adapter


__all__ = ["AsrProviderAdapterRouter"]
