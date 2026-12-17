"""Application-layer command for ``POST /v1/asr/text`` / ``text-spk`` / ``text-spk-time``."""

from __future__ import annotations

from dataclasses import dataclass

from stabledge_mh.config.asr_constants import ASR_DEFAULT_MODEL_ID
from stabledge_mh.domain.enums.asr_task_type_enum import AsrTaskTypeEnum
from stabledge_mh.domain.models.asr_task import AsrAudioUpload, AsrRecognitionOptions
from stabledge_mh.domain.models.caller_identity import BillingIdentity


@dataclass(frozen=True, slots=True)
class AsrTaskSubmitCommand:
    """One recognition submission; exactly one of ``audio_file`` / ``audio_url``.

    ``model_id`` is the caller's ``model`` form field (``funasr`` when absent).
    """

    task_type: AsrTaskTypeEnum
    options: AsrRecognitionOptions
    audio_file: AsrAudioUpload | None
    audio_url: str | None
    billing_identity: BillingIdentity
    trace_id: str
    request_id: str
    model_id: str = ASR_DEFAULT_MODEL_ID


__all__ = ["AsrTaskSubmitCommand"]
