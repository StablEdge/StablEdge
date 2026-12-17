"""Adapter router dedicated to the Video capability domain."""

from __future__ import annotations

from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.providers.video.base import BaseVideoGenerationAdapter


class VideoProviderAdapterRouter:
    """Resolve provider-specific Video adapters."""

    def __init__(
        self,
        video_adapters: dict[ProviderEnum, BaseVideoGenerationAdapter] | None = None,
    ) -> None:
        self._video_adapters = dict(video_adapters) if video_adapters else {}

    def route_video(self, provider: ProviderEnum) -> BaseVideoGenerationAdapter:
        adapter = self._video_adapters.get(provider)
        if adapter is None:
            raise ValidationException(f"unsupported video provider: {provider.value}")
        return adapter

    def registered_video_providers(self) -> frozenset[ProviderEnum]:
        return frozenset(self._video_adapters.keys())


__all__ = ["VideoProviderAdapterRouter"]
