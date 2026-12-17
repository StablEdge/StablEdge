"""Video model registry service abstractions."""

from __future__ import annotations

from typing import Protocol

from stabledge_mh.domain.models.video_model_config import VideoModelConfig


class VideoModelRegistryService(Protocol):
    """Protocol for resolving Video model configuration."""

    async def get_model_config(self, model_id: str) -> VideoModelConfig:
        """Return one configured Video model."""
        ...

    async def list_available_models(self) -> list[VideoModelConfig]:
        """Return available Video models."""
        ...

    async def list_provider_models(self) -> list[VideoModelConfig]:
        """Return YAML/registry video models safe for endpoint setup."""
        ...


__all__ = ["VideoModelRegistryService"]
