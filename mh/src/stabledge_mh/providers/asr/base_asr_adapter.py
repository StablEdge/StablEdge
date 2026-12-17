"""Adapter protocols of the ASR domain.

Every engine adapter builds its own upstream request, calls it and maps the
answer / failure; the application service only knows these protocols.
A failure that another row of
the same model may survive is raised as ``RetryableProviderException``; its
subclass ``AsrUpstreamTransientException`` marks a call the upstream did not
process, which is retried on the same row first (7.7).
"""

from __future__ import annotations

from typing import Protocol

from stabledge_mh.domain.enums.asr_task_type_enum import AsrTaskTypeEnum
from stabledge_mh.domain.models.asr_model import AsrModelConfig
from stabledge_mh.domain.models.asr_task import AsrRecognitionOptions, AsrServiceStatus, AsrTaskResult
from stabledge_mh.domain.models.provider_credential import ProviderCredential


class BaseAsrAdapter(Protocol):
    """Recognise one saved audio file with one upstream row (blocking)."""

    def recognize(
        self,
        *,
        task_type: AsrTaskTypeEnum,
        audio_path: str,
        options: AsrRecognitionOptions,
        model: AsrModelConfig,
        credential: ProviderCredential,
    ) -> AsrTaskResult:
        """Run in an ASR worker thread; ``options`` are the FunASR form fields.

        :raises RetryableProviderException: the next row may still succeed.
        """
        ...


class AsrStatusAdapter(Protocol):
    """Liveness probe behind ``GET /v1/asr/is_running`` (FunASR only)."""

    async def get_status(self, *, credential: ProviderCredential) -> AsrServiceStatus:
        """Forward the upstream liveness payload."""
        ...


__all__ = ["AsrStatusAdapter", "BaseAsrAdapter"]
