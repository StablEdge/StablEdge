"""Hub-side adapter for Azure OpenAI image generations and edits.

Implements :class:`BaseImageGenerationAdapter` for the ``AZURE_OPENAI``
provider. Reads ``relay_context.capability`` to
dispatch between Azure ``/images/generations`` and ``/images/edits``;
no boolean ``is_edit`` flag is introduced.

URL resolution rules:

* ``ProviderCredential.base_url`` carries the full deployment URL
  (``https://<resource>.openai.azure.com/openai/deployments/<deployment>/images/generations?api-version=...``).
* Legacy SQL URLs pinned to ``api-version=2024-02-01`` are upgraded at runtime
  to ``2025-04-01-preview`` for both generations and edits, without mutating
  SQL. Edits also swap ``/images/generations`` → ``/images/edits``. Any other
  base URL shape is rejected as misconfiguration.
* When ``base_url`` is empty (bare-env-key fallback), the
  adapter raises ``CONFIG_ERROR`` because no deployment can be inferred.

Authentication: the credential's ``api_key`` becomes either the
``Api-Key`` header (Azure REST native auth) or ``Authorization:
Bearer`` when ``credential.extra_config["auth_mode"] == "bearer"``.
The latter keeps parity with legacy ``image-westus.txt`` smoke-test
commands while preserving ``api-key`` as the production default.
"""

from __future__ import annotations

import logging
from http import HTTPStatus
from typing import Any, Callable
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from stabledge_mh.config.constants import IMAGE_GENERATION_LOGGER
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException
from stabledge_mh.domain.models.image_generation_request import ImageGenerationRequest
from stabledge_mh.domain.models.image_generation_result import ImageGenerationResult
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.providers.base import BaseImageGenerationAdapter
from stabledge_mh.providers.image.azure_openai.azure_openai_constants import (
    CONTENT_TYPE_JSON,
    HEADER_API_KEY,
    HEADER_AUTHORIZATION,
    HEADER_CONTENT_TYPE,
    IMAGE_API_VERSION,
    LEGACY_IMAGE_API_VERSION,
    PATH_IMAGES_EDITS,
    PATH_IMAGES_GENERATIONS,
)
from stabledge_mh.providers.image.azure_openai.client_factory import AzureOpenAIClientFactory
from stabledge_mh.providers.image.azure_openai.image_error_mapping import (
    map_azure_response_to_exception,
)
from stabledge_mh.providers.image.azure_openai.image_request_builder import (
    build_edit_multipart,
    build_generation_body,
)
from stabledge_mh.providers.image.azure_openai.image_response_parser import parse_success
from stabledge_mh.providers.image.azure_openai.image_retry import post_with_retries
from stabledge_mh.providers.image.image_call_timeout import resolve_call_timeout_seconds
from stabledge_mh.services.image_quality_resolver import resolve_quality_for_upstream
from stabledge_mh.services.image_size_canonicalizer import validate_image_size

logger = logging.getLogger(IMAGE_GENERATION_LOGGER)

# Default retry budget for Azure image calls. Mirrors the
# azure_openai_backend default; centralized so tests can override
# without re-deriving from settings.
_DEFAULT_MAX_RETRIES: int = 2

# Callable signature for resolving per-model ``size_constraints`` by
# vendor model name. Used by the adapter to enforce model-specific
# dimension surfaces before the upstream call.
SizeConstraintsProvider = Callable[[str], "dict[str, Any] | None"]
# Callable signature for resolving per-model ``default_params`` by vendor
# model name. Used to feed yaml ``default_params.quality`` into the
# hub-side §5.3 quality decision table.
DefaultParamsProvider = Callable[[str], "dict[str, Any] | None"]
# Callable signature for resolving per-model ``constraints.quality_levels``
# (yaml). Used to feed the §5.3 quality decision table.
QualityLevelsProvider = Callable[[str], "list[str] | None"]


class AzureOpenAIImageGenerationAdapter(BaseImageGenerationAdapter):
    """Adapter implementing ``image_generation`` + ``image_edit`` capabilities."""

    def __init__(
        self,
        client_factory: AzureOpenAIClientFactory,
        *,
        max_retries: int = _DEFAULT_MAX_RETRIES,
        size_constraints_provider: SizeConstraintsProvider | None = None,
        default_params_provider: DefaultParamsProvider | None = None,
        quality_levels_provider: QualityLevelsProvider | None = None,
    ) -> None:
        """
        :param client_factory: factory producing per-call ``httpx.AsyncClient``
            instances; injected for testability (``MockTransport``).
        :param max_retries: additional attempts after the first; clamped to
            ``max(0, value)`` inside the retry helper.
        :param size_constraints_provider: optional callable resolving model
            ``size_constraints`` by ``provider_model``; used by the adapter
            to enforce per-model dimension surfaces *before* the upstream
            call. Default ``None`` (skip validation; the application
            service may have validated already).
        :param default_params_provider: optional callable resolving model
            ``default_params`` by ``provider_model``. Feeds the
            quality-resolution helper (§5.3) so the upstream ``quality``
            field can be dropped or back-filled from yaml when callers
            send the unified-interface ``none`` escape value.
        :param quality_levels_provider: optional callable resolving model
            ``constraints.quality_levels`` (yaml). Same purpose as
            ``default_params_provider``; both default to ``None`` which
            collapses the §5.3 table to "always drop quality" — safe but
            removes hub's ability to forward upstream quality knobs.
        """
        self._client_factory = client_factory
        self._max_retries = max(0, max_retries)
        self._size_constraints_provider = size_constraints_provider
        self._default_params_provider = default_params_provider
        self._quality_levels_provider = quality_levels_provider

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
                    f"azure_openai adapter only serves image_generation / "
                    f"image_edit, got {capability.value}"
                ),
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            )

        target_url = self._resolve_target_url(base_url=credential.base_url, capability=capability)
        target_label = _target_label_from_url(target_url)
        size_constraints = (
            self._size_constraints_provider(relay_context.provider_model)
            if self._size_constraints_provider is not None
            else None
        )
        effective_aspect_ratio = request.aspect_ratio
        if (not effective_aspect_ratio or effective_aspect_ratio == "auto") and isinstance(
            request.extra, dict
        ):
            effective_aspect_ratio = str(request.extra.get("aspect_ratio") or "")
        canonical_size = validate_image_size(
            size=request.size,
            size_constraints=size_constraints,
            aspect_ratio=effective_aspect_ratio,
        )
        resolved_quality = resolve_quality_for_upstream(
            request_quality=request.quality,
            default_params=(
                self._default_params_provider(relay_context.provider_model)
                if self._default_params_provider is not None
                else None
            ),
            quality_levels=(
                self._quality_levels_provider(relay_context.provider_model)
                if self._quality_levels_provider is not None
                else None
            ),
        )

        # Shared 0.4.5 per-attempt wall-clock budget (same value as the
        # httpx per-phase timeout below).
        total_timeout_seconds = resolve_call_timeout_seconds(
            relay_context.timeout_seconds,
            fallback_seconds=getattr(self._client_factory, "default_timeout_seconds", None),
        )
        async with self._client_factory.build(
            timeout_seconds=relay_context.timeout_seconds
        ) as http_client:
            if capability == RouteCapabilityEnum.IMAGE_GENERATION:
                body = build_generation_body(
                    request=request,
                    provider_model=relay_context.provider_model,
                    target_url=target_url,
                    canonical_size=canonical_size,
                    resolved_quality=resolved_quality,
                )
                headers = self._build_headers(credential=credential, content_type_json=True)
                response = await post_with_retries(
                    client=http_client,
                    url=target_url,
                    headers=headers,
                    max_retries=self._max_retries,
                    target_label=target_label,
                    operation="generate",
                    json_body=body,
                    total_timeout_seconds=total_timeout_seconds,
                )
            else:
                data, files = await build_edit_multipart(
                    request=request,
                    provider_model=relay_context.provider_model,
                    target_url=target_url,
                    canonical_size=canonical_size,
                    resolved_quality=resolved_quality,
                    http_client=http_client,
                )
                headers = self._build_headers(credential=credential, content_type_json=False)
                response = await post_with_retries(
                    client=http_client,
                    url=target_url,
                    headers=headers,
                    max_retries=self._max_retries,
                    target_label=target_label,
                    operation="edit",
                    data=data,
                    files=files,
                    total_timeout_seconds=total_timeout_seconds,
                )

            return self._handle_response(
                response_status=response.status_code,
                response_body=_safe_json(response),
                provider_model=relay_context.provider_model,
                request=request,
                canonical_size=canonical_size,
                target_label=target_label,
            )

    def _resolve_target_url(
        self,
        *,
        base_url: str,
        capability: RouteCapabilityEnum,
    ) -> str:
        url = (base_url or "").strip()
        if not url:
            raise NonRetryableProviderException(
                message=(
                    "azure_openai credential base_url is empty; the deployment "
                    "URL must come from the credential file"
                ),
                code=ErrorCodeEnum.CONFIG_ERROR,
            )
        if capability == RouteCapabilityEnum.IMAGE_EDIT:
            if PATH_IMAGES_GENERATIONS in url:
                return _upgrade_image_api_version(
                    url.replace(PATH_IMAGES_GENERATIONS, PATH_IMAGES_EDITS)
                )
            if PATH_IMAGES_EDITS in url:
                return _upgrade_image_api_version(url)
            raise NonRetryableProviderException(
                message=(
                    "azure_openai credential base_url does not contain a known "
                    "image operation segment; expected "
                    f"{PATH_IMAGES_GENERATIONS!r} or {PATH_IMAGES_EDITS!r}"
                ),
                code=ErrorCodeEnum.CONFIG_ERROR,
            )
        # Generation: switch /edits → /generations when needed, then upgrade
        # legacy API versions so transparent backgrounds reach Azure.
        if PATH_IMAGES_EDITS in url:
            url = url.replace(PATH_IMAGES_EDITS, PATH_IMAGES_GENERATIONS)
        return _upgrade_image_api_version(url)

    @staticmethod
    def _build_headers(
        *,
        credential: ProviderCredential,
        content_type_json: bool,
    ) -> dict[str, str]:
        if not credential.api_key:
            raise NonRetryableProviderException(
                message="azure_openai credential is missing api_key",
                code=ErrorCodeEnum.PROVIDER_AUTH_FAILED,
                status_code=HTTPStatus.UNAUTHORIZED,
            )
        extra = credential.extra_config or {}
        auth_mode = extra.get("auth_mode") if isinstance(extra, dict) else None
        if auth_mode == "bearer":
            headers = {HEADER_AUTHORIZATION: f"Bearer {credential.api_key}"}
        else:
            headers = {HEADER_API_KEY: credential.api_key}
        if content_type_json:
            headers[HEADER_CONTENT_TYPE] = CONTENT_TYPE_JSON
        return headers

    @staticmethod
    def _handle_response(
        *,
        response_status: int,
        response_body: dict[str, Any],
        provider_model: str,
        request: ImageGenerationRequest,
        canonical_size: str,
        target_label: str,
    ) -> ImageGenerationResult:
        if response_status == 200:
            return parse_success(
                body=response_body,
                provider_model=provider_model,
                n_requested=request.n,
                aspect_ratio=request.aspect_ratio,
                canonical_size=canonical_size or request.size,
                quality=request.quality,
                response_format=request.response_format,
            )
        raise map_azure_response_to_exception(
            status_code=response_status,
            body=response_body,
            target_label=target_label,
        )


def _safe_json(response: Any) -> dict[str, Any]:
    """Best-effort JSON decode that never raises."""
    try:
        body = response.json()
    except Exception:  # noqa: BLE001 - defensive against malformed bodies
        return {}
    return body if isinstance(body, dict) else {}


def _upgrade_image_api_version(url: str) -> str:
    """Upgrade legacy Azure image URLs at runtime, leaving SQL unchanged."""
    parts = urlsplit(url)
    query_pairs = parse_qsl(parts.query, keep_blank_values=True)
    changed = False
    upgraded_pairs: list[tuple[str, str]] = []
    for key, value in query_pairs:
        if key == "api-version" and value == LEGACY_IMAGE_API_VERSION:
            upgraded_pairs.append((key, IMAGE_API_VERSION))
            changed = True
            continue
        upgraded_pairs.append((key, value))
    if not changed:
        return url
    return urlunsplit(
        (
            parts.scheme,
            parts.netloc,
            parts.path,
            urlencode(upgraded_pairs),
            parts.fragment,
        )
    )


def _target_label_from_url(url: str) -> str:
    from stabledge_mh.providers.image.azure_openai.azure_openai_constants import (
        PATH_DEPLOYMENTS_PREFIX,
    )

    if PATH_DEPLOYMENTS_PREFIX in url:
        tail = url.split(PATH_DEPLOYMENTS_PREFIX, 1)[1]
        return tail.split("/", 1)[0] or "<generation_url>"
    return "<generation_url>"
