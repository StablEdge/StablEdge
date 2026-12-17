"""Protocol boundary for video provider adapters."""

from __future__ import annotations

from typing import Protocol

from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.domain.models.video_generation_request import VideoGenerationRequest
from stabledge_mh.domain.models.video_generation_result import VideoGenerationResult
from stabledge_mh.domain.models.video_generation_task import VideoGenerationTask


class BaseVideoGenerationAdapter(Protocol):
    """Provider adapter protocol for asynchronous video generation."""

    async def create_task(
        self,
        *,
        request: VideoGenerationRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> VideoGenerationTask:
        """Submit one video generation task to the upstream provider."""
        ...

    async def get_task(
        self,
        *,
        provider_task_id: str,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> VideoGenerationResult:
        """Fetch the latest upstream task state."""
        ...


__all__ = ["BaseVideoGenerationAdapter"]
