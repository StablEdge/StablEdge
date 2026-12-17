"""Speech recognition components of the Me core, built once per app.

The task service is the server's :class:`AsrTaskApplicationService`
unchanged; only its collaborators are local: SQLite tasks
(:class:`LiteAsrTaskRepository`), ``config.yaml`` models and keys
(:mod:`app.lite.asr_models`), uploads under ``<data-dir>/data/asr_upload``.
No pricer: completed tasks are recorded as ``pricing_disabled`` (local
statistics only; pricing comes in the second stage, §3.5).

The local identity: service ``me-local``, no company. Task rows need a
company and user value for the visibility filter, so both are the nil UUID;
no response exposes them (§11 Q12).
"""

from __future__ import annotations

import os
import socket
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from stabledge_mh.application.services.asr_task_application_service import AsrTaskApplicationService
from stabledge_mh.config.asr_constants import (
    ASR_DEFAULT_ENDPOINT_CONCURRENCY,
    ASR_RANDOM_ID_CHARS,
    ASR_SERVICE_BUSY_STATUS,
    ASR_TASK_MAX_THREADS,
    ASR_TASK_THREAD_NAME_PREFIX,
    ASR_WORKER_ID_RANDOM_LENGTH,
)
from stabledge_mh.domain.models.asr_task import AsrServiceStatus
from stabledge_mh.domain.models.caller_identity import BillingIdentity
from stabledge_mh.infra.storage.asr_audio_storage import AsrAudioStorage
from stabledge_mh.lite.asr_models import LiteAsrCredentialSelector, LiteAsrModelRegistry
from stabledge_mh.lite.asr_tasks import LiteAsrTaskRepository
from stabledge_mh.lite.constants import LITE_LOCAL_SERVICE_ID
from stabledge_mh.lite.registry import LiteCredentialResolver
from stabledge_mh.lite.runtime import LiteRuntime
from stabledge_mh.lite.usage_context import ASR_MAX_UPLOAD_BYTES
from stabledge_mh.lite.voice_types import (
    PROTOCOL_FUNASR_HTTP,
    PROTOCOL_OPENAI_TRANSCRIPTIONS,
    VOICE_TYPE_CATALOG,
)
from stabledge_mh.providers.asr.asr_provider_adapter_router import AsrProviderAdapterRouter
from stabledge_mh.providers.asr.base_asr_adapter import BaseAsrAdapter
from stabledge_mh.providers.asr.funasr.funasr_http_adapter import FunAsrHttpAdapter
from stabledge_mh.providers.asr.openai_compatible.openai_compatible_transcription_adapter import (
    OpenAiCompatibleTranscriptionAdapter,
)
from stabledge_mh.utils.uuid_util import new_random_token

ASR_UPLOAD_DIR_NAME = "asr_upload"
LOCAL_NIL_UUID = "00000000-0000-0000-0000-000000000000"
# ``status`` of ``GET /v1/asr/is_running`` when no callable model has a liveness probe.
ASR_STATUS_UNAVAILABLE = "unavailable"

LOCAL_ASR_IDENTITY = BillingIdentity(
    user_uuid=LOCAL_NIL_UUID,
    company_uuid=LOCAL_NIL_UUID,
    caller_service=LITE_LOCAL_SERVICE_ID,
)


def _worker_id() -> str:
    random_part = new_random_token(alphabet=ASR_RANDOM_ID_CHARS, length=ASR_WORKER_ID_RANDOM_LENGTH)
    return f"{socket.gethostname()}:{os.getpid()}:{random_part}"


def _adapter_router(funasr: FunAsrHttpAdapter) -> AsrProviderAdapterRouter:
    """Each voice type's adapter key -> the adapter of the protocol the catalogue declares."""
    by_protocol: dict[str, BaseAsrAdapter] = {
        PROTOCOL_FUNASR_HTTP: funasr,
        PROTOCOL_OPENAI_TRANSCRIPTIONS: OpenAiCompatibleTranscriptionAdapter(),
    }
    return AsrProviderAdapterRouter(
        {spec.provider: by_protocol[spec.protocol] for spec in VOICE_TYPE_CATALOG}
    )


@dataclass(slots=True)
class LiteAsr:
    """Registry, selector, task repository and service shared by the ASR routes."""

    registry: LiteAsrModelRegistry
    selector: LiteAsrCredentialSelector
    repository: LiteAsrTaskRepository
    service: AsrTaskApplicationService
    status_adapter: FunAsrHttpAdapter
    max_upload_bytes: int = ASR_MAX_UPLOAD_BYTES
    _last_status: AsrServiceStatus | None = field(default=None)

    async def service_status(self) -> AsrServiceStatus:
        """``/is_running`` for the first callable model whose type has a liveness probe.

        Same rule as the server: ``busy`` without calling the upstream while
        one of that model's tasks is recognizing (the FunASR service answers
        only after it); ``unavailable`` when no such model is configured.
        """
        probed = [binding for binding in self.registry.bindings() if binding.type_spec.status_probe]
        if not probed:
            return AsrServiceStatus(
                status=ASR_STATUS_UNAVAILABLE, model_loaded=False, model="", device=""
            )
        binding = probed[0]
        now = datetime.now(timezone.utc)
        if await self.repository.has_processing(model_id=binding.entry.model_id, now=now):
            last = self._last_status
            return AsrServiceStatus(
                status=ASR_SERVICE_BUSY_STATUS,
                model_loaded=True,
                model="" if last is None else last.model,
                device="" if last is None else last.device,
            )
        rows = await self.selector.select(binding.config, company_uuid=None)
        status = await self.status_adapter.get_status(credential=rows[0].credential)
        self._last_status = status
        return status

    async def purge_finished(self, retention_days: int) -> int:
        cutoff = datetime.now(timezone.utc) - timedelta(days=retention_days)
        return await self.repository.purge_finished_before(cutoff)


def build_lite_asr(runtime: LiteRuntime, resolver: LiteCredentialResolver) -> LiteAsr:
    """Construct every component; no I/O beyond creating the upload directory."""
    registry = LiteAsrModelRegistry(runtime.config_store)
    selector = LiteAsrCredentialSelector(runtime.config_store, resolver)
    repository = LiteAsrTaskRepository(runtime.db, runtime.usage_store, runtime.config_store)
    # The FunASR adapter also answers the liveness probe (``status_probe`` types).
    status_adapter = FunAsrHttpAdapter()
    router = _adapter_router(status_adapter)
    service = AsrTaskApplicationService(
        repository=repository,
        audio_storage=AsrAudioStorage(
            runtime.data_dir.data_dir / ASR_UPLOAD_DIR_NAME, max_bytes=ASR_MAX_UPLOAD_BYTES
        ),
        registry=registry,
        credential_selector=selector,
        adapter_router=router,
        status_adapter=status_adapter,
        executor=ThreadPoolExecutor(
            max_workers=ASR_TASK_MAX_THREADS, thread_name_prefix=ASR_TASK_THREAD_NAME_PREFIX
        ),
        default_slots=ASR_DEFAULT_ENDPOINT_CONCURRENCY,
        worker_id=_worker_id(),
        pricer=None,
    )
    return LiteAsr(
        registry=registry,
        selector=selector,
        repository=repository,
        service=service,
        status_adapter=status_adapter,
    )


__all__ = [
    "ASR_STATUS_UNAVAILABLE",
    "ASR_UPLOAD_DIR_NAME",
    "LOCAL_ASR_IDENTITY",
    "LiteAsr",
    "build_lite_asr",
]
