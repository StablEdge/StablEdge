"""Build the Me core FastAPI app: only the kept routes, local dependencies swapped in.

The server routers for the three standard model interfaces and ``POST
/v1/files`` are mounted unchanged; their dependencies are replaced through
``dependency_overrides`` so the request path (validation, adapters,
streaming, idempotency) is byte-for-byte the gateway's. Nothing from the
enterprise surface (admin, pricing, catalog, pools, company scope) is
mounted. ``/v1/anthropic/messages`` is not mounted either: the unified
``/v1/messages`` already serves every type, Anthropic included (§11 Q2).

Speech recognition (batch 3) mounts the server ASR route functions the
same way (:mod:`app.lite.routes_asr`) with the local identity, the default
model filled into the form, and the task service of :mod:`app.lite.asr_runtime`.

Image tasks (batch 4) mount the server task router unchanged with the local
identity and the task service of :mod:`app.lite.image_runtime`; the
in-process worker starts and stops with the app. Image status, models and
capability routes answer from :mod:`app.lite.image_catalog`. Video tasks mount the
server submit / detail / cancel functions (:mod:`app.lite.routes_video`) with
the services of :mod:`app.lite.video_runtime`; the in-process submitter and
poller start and stop with the app.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import NoReturn, cast

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from starlette.types import ExceptionHandler

from stabledge_mh.api.dependencies import (
    get_billing_identity,
    get_chat_completions_application_service,
    get_files_application_service,
    get_image_capability_application_service,
    get_image_catalog_application_service,
    get_image_model_registry_service,
    get_messages_application_service,
    get_request_principal,
    get_responses_application_service,
)
from stabledge_mh.api.dependencies.asr_identity import get_asr_caller_identity, get_asr_principal
from stabledge_mh.api.dependencies.asr_runtime import (
    get_asr_model_runtime,
    get_asr_task_application_service,
)
from stabledge_mh.api.dependencies.image_job_runtime import get_image_job_application_service
from stabledge_mh.api.dependencies.stream_retry_policy import build_prefirst_retry_policy
from stabledge_mh.api.dependencies.text_gateway_router import build_text_provider_adapter_router
from stabledge_mh.api.dependencies.text_idempotency import get_text_inference_idempotency_service
from stabledge_mh.api.dependencies.video_repositories import get_video_multimedia_model_repository
from stabledge_mh.api.dependencies.video_runtime import (
    get_video_generation_application_service,
    get_video_model_registry_service,
    get_video_task_application_service,
)
from stabledge_mh.api.error_handlers import (
    request_validation_exception_handler,
    unhandled_exception_handler,
)
from stabledge_mh.api.middleware import RequestContextMiddleware
from stabledge_mh.api.schemas.request.asr import asr_recognition_form
from stabledge_mh.api.v1.chat_completions import router as chat_router
from stabledge_mh.api.v1.files import router as files_router
from stabledge_mh.api.v1.image_capability import router as image_capability_router
from stabledge_mh.api.v1.image_jobs import router as image_jobs_router
from stabledge_mh.api.v1.responses import router as responses_router
from stabledge_mh.api.v1.unified_messages import router as unified_messages_router
from stabledge_mh.application.services.chat_completions_service import ChatCompletionsApplicationService
from stabledge_mh.application.services.files_application_service import FilesApplicationService
from stabledge_mh.application.services.messages_application_service import MessagesApplicationService
from stabledge_mh.application.services.responses_service import ResponsesApplicationService
from stabledge_mh.application.services.text_inference_idempotency_application_service import (
    TextInferenceIdempotencyService,
)
from stabledge_mh.config.settings import get_settings
from stabledge_mh.domain.exceptions.base_exception import AppBaseException
from stabledge_mh.domain.models.request_principal import RequestPrincipal
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.lite.asr_runtime import LOCAL_ASR_IDENTITY, LiteAsr, build_lite_asr
from stabledge_mh.lite.config_test import ConfigTester
from stabledge_mh.lite.constants import LITE_LOCAL_SERVICE_ID, RETENTION_SWEEP_INTERVAL_SECONDS
from stabledge_mh.lite.errors import LiteHttpError, lite_app_exception_handler, lite_http_error_handler
from stabledge_mh.lite.guard import LiteGuardMiddleware
from stabledge_mh.lite.idempotency_store import InMemoryTextInferenceIdempotencyRepository
from stabledge_mh.lite.image_catalog import LiteImageCapabilityService, LiteImageCatalogService
from stabledge_mh.lite.image_runtime import LiteImage, build_lite_image
from stabledge_mh.lite.model_discovery import ModelDiscoverer
from stabledge_mh.lite.prompt_cache import LitePromptCacheScopeResolver
from stabledge_mh.lite.registry import (
    LiteCredentialResolver,
    LiteModelConfigRepository,
    NullProviderApiKeyRepository,
)
from stabledge_mh.lite.routes_asr import lite_recognition_form
from stabledge_mh.lite.routes_asr import router as lite_asr_router
from stabledge_mh.lite.routes_config import router as lite_config_router
from stabledge_mh.lite.routes_image import router as lite_image_router
from stabledge_mh.lite.routes_misc import router as lite_misc_router
from stabledge_mh.lite.routes_presets import router as lite_presets_router
from stabledge_mh.lite.routes_resources import router as lite_resources_router
from stabledge_mh.lite.routes_usage import router as lite_usage_router
from stabledge_mh.lite.routes_video import router as lite_video_router
from stabledge_mh.lite.runtime import LiteRuntime
from stabledge_mh.lite.usage_store import LiteUsageRecordRepository
from stabledge_mh.lite.video_runtime import LiteVideo, build_lite_video
from stabledge_mh.services.api_key_selector import ApiKeySelector
from stabledge_mh.services.model_registry_service import ModelRegistryService

logger = get_logger("model_hub.lite.app")

_UPLOAD_OBJECT_PREFIX = "uploads"
_LOCAL_PRINCIPAL = RequestPrincipal(
    service_id=LITE_LOCAL_SERVICE_ID,
    company_uuid=None,
    authenticated=True,
)


def _local_principal() -> RequestPrincipal:
    """The guard already checked the call token; every caller is the local user."""
    return _LOCAL_PRINCIPAL


def _server_only_dependency() -> NoReturn:
    """Override of a dependency that only routes Me does not mount declare
    (the ASR / video model admin routes); it is never solved in Me."""
    raise RuntimeError("server-only dependency: its route is not mounted in Me")


class _TextServices:
    """The three text services sharing one registry / resolver / adapter router."""

    def __init__(self, runtime: LiteRuntime) -> None:
        settings = get_settings()
        registry = ModelRegistryService(LiteModelConfigRepository(runtime.config_store))
        key_selector = ApiKeySelector(NullProviderApiKeyRepository())
        resolver = LiteCredentialResolver(runtime.config_store, runtime.broker, runtime.trust)
        router = build_text_provider_adapter_router()
        usage = LiteUsageRecordRepository(runtime.usage_store, runtime.config_store)
        self._registry = registry
        self._key_selector = key_selector
        self._router = router
        self._usage = usage
        self._prompt_cache = LitePromptCacheScopeResolver(runtime.config_store)
        self.resolver = resolver
        # The model view and the component's attempt cap resolve adapters with it.
        runtime.text_adapter_router = router
        common = {
            "model_registry_service": registry,
            "api_key_selector": key_selector,
            "provider_adapter_router": router,
            "usage_billing_repository": usage,
            "text_pricing_calculator": None,
            "credential_resolver": resolver,
            "model_callability_service": None,
            "mcp_tool_orchestration_service": None,
        }
        self.chat = ChatCompletionsApplicationService(**common)  # type: ignore[arg-type]
        self.responses = ResponsesApplicationService(**common)  # type: ignore[arg-type]
        self.messages = MessagesApplicationService(
            **common,  # type: ignore[arg-type]
            api_pool_repository=None,
            prefirst_retry_policy=build_prefirst_retry_policy(settings),
            prompt_cache_resolver=self._prompt_cache,
        )
        self.idempotency = TextInferenceIdempotencyService(
            InMemoryTextInferenceIdempotencyRepository()
        )
        self.files = FilesApplicationService(
            object_storage=runtime.file_storage,
            uploaded_file_repository=runtime.file_repository,
            object_key_prefix=_UPLOAD_OBJECT_PREFIX,
        )

    def messages_with_resolver(self, resolver: object) -> MessagesApplicationService:
        """A Messages service sharing everything but the key resolver (connection tests).

        No pre-first-event retry policy override: tests are non-streaming.
        """
        return MessagesApplicationService(
            model_registry_service=self._registry,
            api_key_selector=self._key_selector,
            provider_adapter_router=self._router,
            usage_billing_repository=self._usage,  # type: ignore[arg-type]
            text_pricing_calculator=None,
            api_pool_repository=None,
            credential_resolver=resolver,  # type: ignore[arg-type]
            model_callability_service=None,
            mcp_tool_orchestration_service=None,
            prompt_cache_resolver=self._prompt_cache,
        )


async def _retention_loop(
    runtime: LiteRuntime, asr: LiteAsr, image: LiteImage, video: LiteVideo, stop: asyncio.Event
) -> None:
    while not stop.is_set():
        server = runtime.config_store.current.server
        try:
            removed_usage = await runtime.usage_store.purge_older_than(server.usage_retention_days)
            removed_files = await runtime.file_repository.purge_older_than(
                server.task_retention_days, runtime.file_storage
            )
            removed_asr = await asr.purge_finished(server.task_retention_days)
            removed_image = await image.purge_finished(server.task_retention_days)
            removed_video = await video.purge_finished(server.task_retention_days)
            if removed_usage or removed_files or removed_asr or removed_image or removed_video:
                logger.info(
                    "lite retention sweep usage=%d files=%d asr_tasks=%d image_tasks=%d"
                    " video_tasks=%d",
                    removed_usage,
                    removed_files,
                    removed_asr,
                    removed_image,
                    removed_video,
                )
        except Exception:  # noqa: BLE001 - a failed sweep retries next round
            logger.exception("lite retention sweep failed")
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(stop.wait(), timeout=RETENTION_SWEEP_INTERVAL_SECONDS)


def create_lite_app(runtime: LiteRuntime) -> FastAPI:
    services = _TextServices(runtime)
    asr = build_lite_asr(runtime, services.resolver)
    image = build_lite_image(runtime, services.resolver)
    image_catalog = LiteImageCatalogService(image.registry)
    image_capability = LiteImageCapabilityService(image.registry)
    video = build_lite_video(runtime, services.resolver)

    @asynccontextmanager
    async def _lifespan(_: FastAPI) -> AsyncIterator[None]:
        stop = asyncio.Event()
        tasks = [
            asyncio.create_task(runtime.config_store.watch(stop), name="lite-config-watch"),
            asyncio.create_task(
                _retention_loop(runtime, asr, image, video, stop), name="lite-retention"
            ),
        ]
        asr.service.start_maintenance()
        # Fails the image tasks a previous run left unfinished, then starts pulling.
        await image.start()
        # Fails video tasks that never reached the upstream; the rest are polled again.
        await video.start()
        try:
            yield
        finally:
            stop.set()
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            # Marks this process's active tasks failed and stops their coroutines.
            await asr.service.shutdown()
            # Cancels running image calls; their rows are swept on the next start.
            await image.stop()
            # Upstream video jobs keep running; the next start polls them again.
            await video.stop()

    app = FastAPI(
        title="StablEdge Me core",
        version=runtime.version,
        lifespan=_lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    app.state.lite = runtime
    app.state.lite_asr = asr
    app.state.lite_image = image
    app.state.lite_video = video
    app.state.lite_tester = ConfigTester(
        resolver=services.resolver,
        service_factory=services.messages_with_resolver,
        results=runtime.test_results,
        usage_store=runtime.usage_store,
        usage_log_enabled=lambda: runtime.config_store.current.server.usage_log,
        principal=_LOCAL_PRINCIPAL,
    )
    app.state.lite_discovery = ModelDiscoverer(broker=runtime.broker, trust=runtime.trust)
    app.add_middleware(RequestContextMiddleware)
    # Added last = outermost: refuses before anything else runs.
    app.add_middleware(
        LiteGuardMiddleware,
        tokens=runtime.tokens,
        config_store=runtime.config_store,
        usage_store=runtime.usage_store,
    )
    app.add_exception_handler(LiteHttpError, cast(ExceptionHandler, lite_http_error_handler))
    app.add_exception_handler(AppBaseException, cast(ExceptionHandler, lite_app_exception_handler))
    app.add_exception_handler(
        RequestValidationError, cast(ExceptionHandler, request_validation_exception_handler)
    )
    app.add_exception_handler(Exception, cast(ExceptionHandler, unhandled_exception_handler))

    app.include_router(chat_router, prefix="/v1")
    app.include_router(responses_router, prefix="/v1")
    app.include_router(unified_messages_router, prefix="/v1")
    app.include_router(files_router, prefix="/v1")
    app.include_router(image_jobs_router, prefix="/v1")
    app.include_router(image_capability_router, prefix="/v1")
    app.include_router(lite_image_router)
    app.include_router(lite_asr_router)
    app.include_router(lite_misc_router)
    app.include_router(lite_config_router)
    app.include_router(lite_resources_router)
    app.include_router(lite_presets_router)
    app.include_router(lite_usage_router)
    app.include_router(lite_video_router)

    app.dependency_overrides[get_request_principal] = _local_principal
    app.dependency_overrides[get_chat_completions_application_service] = lambda: services.chat
    app.dependency_overrides[get_responses_application_service] = lambda: services.responses
    app.dependency_overrides[get_messages_application_service] = lambda: services.messages
    app.dependency_overrides[get_text_inference_idempotency_service] = lambda: services.idempotency
    app.dependency_overrides[get_files_application_service] = lambda: services.files
    app.dependency_overrides[get_asr_principal] = _local_principal
    app.dependency_overrides[get_asr_caller_identity] = lambda: LOCAL_ASR_IDENTITY
    app.dependency_overrides[asr_recognition_form] = lite_recognition_form
    app.dependency_overrides[get_asr_task_application_service] = lambda: asr.service
    app.dependency_overrides[get_billing_identity] = lambda: LOCAL_ASR_IDENTITY
    app.dependency_overrides[get_image_job_application_service] = lambda: image.service
    app.dependency_overrides[get_image_model_registry_service] = lambda: image.registry
    app.dependency_overrides[get_image_catalog_application_service] = lambda: image_catalog
    app.dependency_overrides[get_image_capability_application_service] = lambda: image_capability
    app.dependency_overrides[get_video_generation_application_service] = lambda: (
        video.submit_service
    )
    app.dependency_overrides[get_video_task_application_service] = lambda: video.task_service
    app.dependency_overrides[get_video_model_registry_service] = lambda: video.registry
    app.dependency_overrides[get_asr_model_runtime] = _server_only_dependency
    app.dependency_overrides[get_video_multimedia_model_repository] = _server_only_dependency
    return app


__all__ = ["create_lite_app"]
