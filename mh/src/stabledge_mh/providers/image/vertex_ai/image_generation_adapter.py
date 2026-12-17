"""Hub-side adapter for Vertex AI Gemini image preview models.

Implements :class:`BaseImageGenerationAdapter` for the
``ProviderEnum.VERTEX_AI`` provider. Reads
``relay_context.capability`` to dispatch between
``/v1/image/generations`` and ``/v1/image/edits`` semantics; Vertex
itself has a single ``models.generate_content`` entry point, so the
capability split is enforced inside the adapter (an edit call without
``image_urls`` is rejected) without any change to the SDK call.

Migration source mapping:

* ``_build_client`` → :class:`VertexAIClientFactory`
* ``_build_contents`` / ``_build_config`` → ``image_request_builder``
* ``_parse_response`` / ``_extract_usage`` → ``image_response_parser``
* error taxonomy from ``core/exceptions.py`` → ``image_error_mapping``

Concurrency note: ``google.genai.Client.models.generate_content`` is
synchronous and may perform blocking IO. The adapter wraps the call in
``asyncio.to_thread`` so the FastAPI worker thread remains free for
other requests.

Timeout semantics (0.4.5) come from the shared
:mod:`app.providers.image.image_call_timeout` module. When the budget
expires on the SDK path the awaiting coroutine is released, but the
thread running the blocking SDK call cannot be cancelled.
"""

from __future__ import annotations

import asyncio
import logging
import time
from http import HTTPStatus
from typing import Any, Callable

import httpx

from stabledge_mh.config.constants import IMAGE_GENERATION_LOGGER
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.image_generation_request import ImageGenerationRequest
from stabledge_mh.domain.models.image_generation_result import ImageGenerationResult, ImageUsage
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.providers.base import BaseImageGenerationAdapter
from stabledge_mh.providers.image.image_call_timeout import (
    ImageCallLabels,
    call_with_total_timeout,
    first_failure_preferring_timeout,
    operation_label_for,
    provider_timeout_or_none,
    resolve_call_timeout_seconds,
)
from stabledge_mh.providers.image.vertex_ai.client_factory import VertexAIClientFactory
from stabledge_mh.providers.image.vertex_ai.image_error_mapping import map_vendor_exception_to_hub
from stabledge_mh.providers.image.vertex_ai.image_request_builder import (
    GeminiImageRequest,
    build_gemini_content_payload,
    build_gemini_image_request,
    resolve_reference_images,
)
from stabledge_mh.providers.image.vertex_ai.image_response_parser import (
    parse_gemini_content_response,
    parse_response,
)

logger = logging.getLogger(IMAGE_GENERATION_LOGGER)

_PROVIDER_LABEL = "vertex_ai"

# Per-model ``default_params`` resolver. Returns ``None`` when the
# model has no YAML defaults, matching the Azure adapter's
# ``size_constraints_provider`` pattern.
DefaultParamsProvider = Callable[[str], "dict[str, Any] | None"]

# Per-model ``size_constraints`` resolver. The Vertex builder consumes
# the YAML ``preset_sizes_by_tier`` table to reverse-map a posted
# ``WIDTHxHEIGHT`` back to the parent tier short code (``512`` /
# ``1K`` / ``2K`` / ``4K``) that ``ImageConfig.image_size`` accepts.
SizeConstraintsProvider = Callable[[str], "dict[str, Any] | None"]

# Async HTTP client factory used to fetch reference images. The Azure
# adapter reuses its REST client; Vertex's SDK does not expose one
# publicly so we keep a separate factory for testability.
HttpClientFactory = Callable[[int], httpx.AsyncClient]


def _default_http_client_factory(timeout_seconds: int) -> httpx.AsyncClient:
    timeout = max(1, timeout_seconds)
    return httpx.AsyncClient(timeout=httpx.Timeout(timeout))


class VertexAIImageGenerationAdapter(BaseImageGenerationAdapter):
    """Adapter implementing ``image_generation`` + ``image_edit`` capabilities."""

    def __init__(
        self,
        client_factory: VertexAIClientFactory,
        *,
        default_params_provider: DefaultParamsProvider | None = None,
        size_constraints_provider: SizeConstraintsProvider | None = None,
        http_client_factory: HttpClientFactory | None = None,
        types_module: Any | None = None,
    ) -> None:
        """
        :param client_factory: factory producing per-request
            ``google.genai.Client`` instances.
        :param default_params_provider: optional callable resolving per-
            model ``default_params`` (``aspect_ratio`` / ``image_size``
            / ``response_modalities``) by ``provider_model``. ``None``
            means "no YAML defaults known"; built-in fallbacks apply.
        :param size_constraints_provider: optional callable resolving
            per-model ``size_constraints`` by ``provider_model``. The
            Vertex request builder uses
            ``size_constraints["preset_sizes_by_tier"]`` to reverse-map
            a posted ``WIDTHxHEIGHT`` to the parent tier short code
            (``512`` / ``1K`` / ``2K`` / ``4K``) that Gemini's
            ``ImageConfig.image_size`` accepts. ``None`` skips the
            reverse lookup; only short-code requests forward to the SDK.
        :param http_client_factory: optional override for reference-
            image fetches (timeout in seconds → ``httpx.AsyncClient``).
            Default: a fresh client with the requested timeout.
        :param types_module: optional pre-imported ``google.genai.types``
            (used by tests with a fake SDK). The adapter imports the
            real module on first call when this is ``None``.
        """
        self._client_factory = client_factory
        self._default_params_provider = default_params_provider
        self._size_constraints_provider = size_constraints_provider
        self._http_client_factory = http_client_factory or _default_http_client_factory
        self._types_module = types_module

    async def generate_image(
        self,
        request: ImageGenerationRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> ImageGenerationResult:
        capability = relay_context.capability
        if capability not in (
            RouteCapabilityEnum.IMAGE_GENERATION,
            RouteCapabilityEnum.IMAGE_EDIT,
        ):
            raise NonRetryableProviderException(
                message=(
                    "vertex_ai adapter only serves image_generation / "
                    f"image_edit, got {capability.value}"
                ),
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            )
        if capability == RouteCapabilityEnum.IMAGE_EDIT and not request.image_urls:
            raise ValidationException(
                "vertex_ai image_edit requires at least one reference image",
                code=ErrorCodeEnum.VALIDATION_ERROR,
            )

        default_params = self._resolve_default_params(relay_context.provider_model)
        size_constraints = self._resolve_size_constraints(relay_context.provider_model)

        timeout_seconds = (
            relay_context.timeout_seconds
            if relay_context.timeout_seconds and relay_context.timeout_seconds > 0
            else self._client_factory.default_timeout_seconds
        )

        async with self._http_client_factory(timeout_seconds) as http_client:
            resolved_references = await resolve_reference_images(
                request=request, http_client=http_client
            )

        if _uses_gemini_content_http(credential):
            try:
                payload = build_gemini_content_payload(
                    request=request,
                    resolved_references=resolved_references,
                    default_params=default_params,
                    size_constraints=size_constraints,
                )
            except (ValidationException, ProviderException):
                raise
            except Exception as exc:  # pragma: no cover - defensive
                raise NonRetryableProviderException(
                    message=f"failed to build Gemini content request: {exc}",
                    code=ErrorCodeEnum.CONFIG_ERROR,
                    status_code=HTTPStatus.INTERNAL_SERVER_ERROR,
                ) from exc
            return await self._generate_gemini_content_http(
                request=request,
                relay_context=relay_context,
                credential=credential,
                payload=payload,
                resolved_references=resolved_references,
                timeout_seconds=timeout_seconds,
            )

        types_module = self._resolve_types_module()
        try:
            sdk_request = build_gemini_image_request(
                types=types_module,
                request=request,
                provider_model=relay_context.provider_model,
                resolved_references=resolved_references,
                default_params=default_params,
                size_constraints=size_constraints,
            )
        except (ValidationException, ProviderException):
            raise
        except Exception as exc:  # pragma: no cover - defensive
            raise NonRetryableProviderException(
                message=f"failed to build vertex_ai SDK request: {exc}",
                code=ErrorCodeEnum.CONFIG_ERROR,
                status_code=HTTPStatus.INTERNAL_SERVER_ERROR,
            ) from exc

        client = self._client_factory.build(credential)

        # Gemini image preview models return a single image per
        # ``generate_content`` call and do not honour a batch count in
        # the request config, so ``request.n > 1`` is served by fanning
        # out N concurrent SDK calls and merging the parsed results.
        requested_n = max(1, int(request.n or 1))

        logger.info(
            "vertex_ai generate_content model=%s refs=%d capability=%s n=%d",
            sdk_request.model,
            len(resolved_references),
            capability.value,
            requested_n,
        )

        total_timeout_seconds = resolve_call_timeout_seconds(
            timeout_seconds,
            fallback_seconds=self._client_factory.default_timeout_seconds,
        )
        labels = ImageCallLabels(
            provider_label=_PROVIDER_LABEL,
            operation=operation_label_for(capability),
            target_label=str(sdk_request.model),
        )

        async def _one_call() -> ImageGenerationResult:
            started = time.monotonic()
            try:
                response = await call_with_total_timeout(
                    lambda: asyncio.to_thread(_invoke_generate_content, client, sdk_request),
                    total_timeout_seconds=total_timeout_seconds,
                    labels=labels,
                )
            except (
                NonRetryableProviderException,
                RetryableProviderException,
            ):
                raise
            except Exception as exc:
                timeout_exc = provider_timeout_or_none(
                    exc,
                    labels=labels,
                    elapsed_seconds=time.monotonic() - started,
                    timeout_seconds=total_timeout_seconds,
                )
                if timeout_exc is not None:
                    raise timeout_exc from exc
                raise map_vendor_exception_to_hub(exc) from exc
            return parse_response(
                response=response,
                provider_model=relay_context.provider_model,
                aspect_ratio=request.aspect_ratio,
                canonical_size=request.size,
                quality=request.quality,
            )

        if requested_n == 1:
            return await _one_call()

        outcomes = await asyncio.gather(
            *(_one_call() for _ in range(requested_n)),
            return_exceptions=True,
        )
        successes = [item for item in outcomes if isinstance(item, ImageGenerationResult)]
        failures = [item for item in outcomes if isinstance(item, BaseException)]
        if failures:
            logger.warning(
                "vertex_ai fan-out n=%d had %d failure(s): %s",
                requested_n,
                len(failures),
                "; ".join(str(f) for f in failures[:3]),
            )
        if not successes:
            raise first_failure_preferring_timeout(failures)
        return _merge_fanout_results(successes)

    async def _generate_gemini_content_http(
        self,
        *,
        request: ImageGenerationRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
        payload: dict[str, Any],
        resolved_references: list[Any],
        timeout_seconds: int,
    ) -> ImageGenerationResult:
        requested_n = max(1, int(request.n or 1))
        endpoint = _gemini_content_endpoint(credential.base_url, relay_context.provider_model)
        logger.info(
            "vertex_ai Gemini Content HTTP model=%s refs=%d capability=%s n=%d endpoint=%s",
            relay_context.provider_model,
            len(resolved_references),
            relay_context.capability.value,
            requested_n,
            endpoint,
        )

        total_timeout_seconds = resolve_call_timeout_seconds(
            timeout_seconds,
            fallback_seconds=self._client_factory.default_timeout_seconds,
        )
        labels = ImageCallLabels(
            provider_label=_PROVIDER_LABEL,
            operation=operation_label_for(relay_context.capability),
            target_label=relay_context.provider_model,
        )

        async def _one_call() -> ImageGenerationResult:
            started = time.monotonic()
            try:
                async with self._http_client_factory(timeout_seconds) as http_client:
                    response = await call_with_total_timeout(
                        lambda: http_client.post(
                            endpoint,
                            headers={"x-goog-api-key": credential.api_key},
                            json=payload,
                        ),
                        total_timeout_seconds=total_timeout_seconds,
                        labels=labels,
                    )
                    if response.is_error:
                        raise _GeminiContentHttpError(response.status_code, response.text)
                    body = response.json()
            except (NonRetryableProviderException, RetryableProviderException):
                raise
            except Exception as exc:
                timeout_exc = provider_timeout_or_none(
                    exc,
                    labels=labels,
                    elapsed_seconds=time.monotonic() - started,
                    timeout_seconds=total_timeout_seconds,
                )
                if timeout_exc is not None:
                    raise timeout_exc from exc
                raise map_vendor_exception_to_hub(exc) from exc
            return parse_gemini_content_response(
                response=body,
                provider_model=relay_context.provider_model,
                aspect_ratio=request.aspect_ratio,
                canonical_size=request.size,
                quality=request.quality,
            )

        if requested_n == 1:
            return await _one_call()
        outcomes = await asyncio.gather(
            *(_one_call() for _ in range(requested_n)), return_exceptions=True
        )
        successes = [item for item in outcomes if isinstance(item, ImageGenerationResult)]
        failures = [item for item in outcomes if isinstance(item, BaseException)]
        if failures:
            logger.warning(
                "vertex_ai Gemini Content fan-out n=%d had %d failure(s): %s",
                requested_n,
                len(failures),
                "; ".join(str(failure) for failure in failures[:3]),
            )
        if not successes:
            raise first_failure_preferring_timeout(failures)
        return _merge_fanout_results(successes)

    def _resolve_default_params(self, provider_model: str) -> dict[str, Any] | None:
        if self._default_params_provider is None:
            return None
        try:
            return self._default_params_provider(provider_model)
        except Exception as exc:  # pragma: no cover - defensive
            logger.warning(
                "vertex_ai default_params_provider raised for model=%s: %s",
                provider_model,
                exc,
            )
            return None

    def _resolve_size_constraints(self, provider_model: str) -> dict[str, Any] | None:
        if self._size_constraints_provider is None:
            return None
        try:
            return self._size_constraints_provider(provider_model)
        except Exception as exc:  # pragma: no cover - defensive
            logger.warning(
                "vertex_ai size_constraints_provider raised for model=%s: %s",
                provider_model,
                exc,
            )
            return None

    def _resolve_types_module(self) -> Any:
        if self._types_module is not None:
            return self._types_module
        try:
            from google.genai import types  # type: ignore[import-not-found]
        except ImportError as exc:  # pragma: no cover - environment issue
            raise NonRetryableProviderException(
                message=(
                    "google-genai SDK is not installed; "
                    "`uv pip install google-genai>=1.39` to enable vertex_ai"
                ),
                code=ErrorCodeEnum.CONFIG_ERROR,
                status_code=HTTPStatus.INTERNAL_SERVER_ERROR,
            ) from exc
        self._types_module = types
        return types


def _merge_fanout_results(results: list[ImageGenerationResult]) -> ImageGenerationResult:
    """Merge per-call results of an ``n > 1`` fan-out into one envelope.

    Images are concatenated in call order; token usage is summed so the
    billing hook sees the true aggregate cost of the fan-out.
    """
    first = results[0]
    merged_images = [img for result in results for img in result.images]
    usages = [result.usage for result in results if result.usage is not None]
    merged_usage: ImageUsage | None = None
    if usages:
        merged_usage = ImageUsage(
            n_images=len(merged_images),
            aspect_ratio=usages[0].aspect_ratio,
            size=usages[0].size,
            quality=usages[0].quality,
            input_tokens=sum(u.input_tokens for u in usages),
            output_tokens=sum(u.output_tokens for u in usages),
            total_tokens=sum(u.total_tokens for u in usages),
            output_tokens_details={"thoughts_tokens": sum(u.thoughts_tokens for u in usages)},
            raw_usage=usages[0].raw_usage,
            text_input_tokens=sum(u.text_input_tokens for u in usages),
            image_input_tokens=sum(u.image_input_tokens for u in usages),
            cached_input_tokens=sum(u.cached_input_tokens for u in usages),
            image_output_tokens=sum(u.image_output_tokens for u in usages),
            thoughts_tokens=sum(u.thoughts_tokens for u in usages),
            # One sub-call without usage makes the aggregate untrustworthy:
            # per_token billing must fall back rather than under-bill.
            token_usage_reported=(
                len(usages) == len(results) and all(u.token_usage_reported for u in usages)
            ),
        )
    return ImageGenerationResult(
        provider=first.provider,
        model=first.model,
        images=merged_images,
        usage=merged_usage,
        created=first.created,
    )


def _invoke_generate_content(client: Any, sdk_request: GeminiImageRequest) -> Any:
    """Synchronous wrapper around ``client.models.generate_content``.

    Kept as a module-level helper so ``asyncio.to_thread`` can call it
    without binding ``self``. The adapter wraps any exception in
    ``map_vendor_exception_to_hub`` after the call returns.
    """
    return client.models.generate_content(
        model=sdk_request.model,
        contents=sdk_request.contents,
        config=sdk_request.config,
    )


class _GeminiContentHttpError(Exception):
    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code


def _uses_gemini_content_http(credential: ProviderCredential) -> bool:
    return credential.base_url.rstrip("/").lower() == "https://api.poixe.com"


def _gemini_content_endpoint(base_url: str, provider_model: str) -> str:
    return f"{base_url.rstrip('/')}/v1beta/models/{provider_model}:generateContent"
