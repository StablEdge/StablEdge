"""Hub-side adapter for Volcengine Ark image generations and edits.

Implements :class:`BaseImageGenerationAdapter` for the ``VOLCENGINE``
provider. Volcengine ``POST /api/v3/images/generations`` covers all
four image flows (text-to-image, image-to-image, multi-image fusion,
multi-reference group generation), so the adapter dispatches between
``IMAGE_GENERATION`` and ``IMAGE_EDIT`` capabilities by varying the
JSON body rather than the URL.

URL resolution rules:

* ``ProviderCredential.base_url`` carries the Ark API root, for example
  ``https://ark.cn-beijing.volces.com/api/v3``. The adapter appends
  ``/images/generations`` (without further mutation) so the base URL
  is the only knob needed to swap regional endpoints.
* When ``base_url`` is empty the adapter raises ``CONFIG_ERROR`` so
  misconfiguration surfaces at request time instead of producing
  ``404`` against ``/images/generations``.

Authentication: the credential's ``api_key`` becomes the
``Authorization: Bearer <key>`` header. Volcengine Ark does not accept
the legacy ``Api-Key`` header style.
"""

from __future__ import annotations

import json
import logging
import os
import time
from http import HTTPStatus
from pathlib import Path
from typing import Any, Callable

from stabledge_mh.config.constants import IMAGE_GENERATION_LOGGER
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.image_generation_request import ImageGenerationRequest
from stabledge_mh.domain.models.image_generation_result import ImageGenerationResult
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.providers.base import BaseImageGenerationAdapter
from stabledge_mh.providers.image.image_call_timeout import resolve_call_timeout_seconds
from stabledge_mh.providers.image.volcengine.client_factory import VolcengineClientFactory
from stabledge_mh.providers.image.volcengine.image_error_mapping import (
    map_volcengine_response_to_exception,
)
from stabledge_mh.providers.image.volcengine.image_request_builder import (
    build_generation_body,
)
from stabledge_mh.providers.image.volcengine.image_response_parser import parse_response
from stabledge_mh.providers.image.volcengine.image_retry import post_with_retries
from stabledge_mh.providers.image.volcengine.volcengine_constants import (
    AUTHORIZATION_BEARER_PREFIX,
    CONTENT_TYPE_JSON,
    HEADER_AUTHORIZATION,
    HEADER_CONTENT_TYPE,
    PATH_IMAGES_GENERATIONS,
    VOLCENGINE_MODES_EDIT,
    VOLCENGINE_MODES_GENERATION,
)

logger = logging.getLogger(IMAGE_GENERATION_LOGGER)

# Default retry budget for Volcengine image calls. The retry helper is
# the same shared with Azure: bounded retries on transient HTTP
# statuses + transport-layer ``httpx.HTTPError`` only.
_DEFAULT_MAX_RETRIES: int = 2
_PROVIDER_POST_DEBUG_DIR_ENV: str = "IMAGE_PROVIDER_POST_DEBUG_DIR"
_PROVIDER_POST_DEBUG_FILENAME: str = "providerpost(RAW).json"

# Callable signature for resolving per-model ``default_params`` by
# vendor model name. The Volcengine adapter uses this to default
# ``size`` when callers send ``size="auto"`` without forcing a hub-side
# size validator (Volcengine accepts both ``WIDTHxHEIGHT`` and the
# preset shorthand ``1K``/``2K``/``4K`` / ``2048x2048``, so the
# canonical hub-side validator is intentionally bypassed).
DefaultParamsProvider = Callable[[str], "dict[str, Any] | None"]


class VolcengineImageGenerationAdapter(BaseImageGenerationAdapter):
    """Adapter implementing ``image_generation`` + ``image_edit`` capabilities."""

    def __init__(
        self,
        client_factory: VolcengineClientFactory,
        *,
        max_retries: int = _DEFAULT_MAX_RETRIES,
        default_params_provider: DefaultParamsProvider | None = None,
    ) -> None:
        """
        :param client_factory: factory producing per-call ``httpx.AsyncClient``
            instances; injected for testability (``MockTransport``).
        :param max_retries: additional attempts after the first; clamped to
            ``max(0, value)`` inside the retry helper.
        :param default_params_provider: optional callable resolving per-model
            ``default_params`` (``size`` / ``watermark`` / ``output_format`` /
            ``response_format`` / ``sequential_image_generation`` /
            ``max_images``) by ``provider_model``. ``None`` skips defaulting.
        """
        self._client_factory = client_factory
        self._max_retries = max(0, max_retries)
        self._default_params_provider = default_params_provider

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
                    f"volcengine adapter only serves image_generation / "
                    f"image_edit, got {capability.value}"
                ),
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            )

        target_url = self._resolve_target_url(base_url=credential.base_url)
        target_label = relay_context.provider_model or "volcengine"

        default_params = (
            self._default_params_provider(relay_context.provider_model)
            if self._default_params_provider is not None
            else None
        )

        # Enforce endpoint <-> mode coherence before building the body.
        # Body-level validation already rejects mismatched
        # ``mode``/``image_urls``; this guard catches the remaining case
        # where the caller hit ``/v1/image/generations`` with a mode
        # reserved for edits (or vice-versa) even though the
        # ``image_urls`` count happens to be plausible for that mode.
        # ``request.mode`` is already the resolved effective mode at
        # this layer — the application service runs
        # ``resolve_volcengine_effective_mode`` and writes the result
        # back into the domain request before the adapter is called,
        # so the adapter no longer needs to re-read
        # ``extra.volcengine.mode``.
        mode = (request.mode or "").strip()
        if (
            capability == RouteCapabilityEnum.IMAGE_GENERATION
            and mode not in VOLCENGINE_MODES_GENERATION
        ):
            raise ValidationException(
                message=(
                    f"volcengine mode {mode!r} is not allowed on "
                    "/v1/image/generations; allowed modes: "
                    f"{sorted(VOLCENGINE_MODES_GENERATION)}"
                ),
                code=ErrorCodeEnum.VALIDATION_ERROR,
                status_code=HTTPStatus.BAD_REQUEST,
            )
        if capability == RouteCapabilityEnum.IMAGE_EDIT and mode not in VOLCENGINE_MODES_EDIT:
            raise ValidationException(
                message=(
                    f"volcengine mode {mode!r} is not allowed on "
                    "/v1/image/edits; allowed modes: "
                    f"{sorted(VOLCENGINE_MODES_EDIT)}"
                ),
                code=ErrorCodeEnum.VALIDATION_ERROR,
                status_code=HTTPStatus.BAD_REQUEST,
            )

        body = build_generation_body(
            request=request,
            provider_model=relay_context.provider_model,
            default_params=default_params,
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
            headers = self._build_headers(credential=credential)
            _write_providerpost_debug_file(
                request=request,
                relay_context=relay_context,
                target_url=target_url,
                headers=headers,
                body=body,
            )
            response = await post_with_retries(
                client=http_client,
                url=target_url,
                headers=headers,
                max_retries=self._max_retries,
                target_label=target_label,
                operation=("edit" if capability == RouteCapabilityEnum.IMAGE_EDIT else "generate"),
                json_body=body,
                total_timeout_seconds=total_timeout_seconds,
            )

            return self._handle_response(
                response_status=response.status_code,
                response_body=_safe_json(response),
                provider_model=relay_context.provider_model,
                request=request,
                canonical_size=str(body.get("size", "")) or request.size,
                target_label=target_label,
            )

    @staticmethod
    def _resolve_target_url(*, base_url: str) -> str:
        url = (base_url or "").strip()
        if not url:
            raise NonRetryableProviderException(
                message=(
                    "volcengine credential base_url is empty; configure "
                    "VOLCENGINE_IMAGE_BASE_URL or set the api root in the "
                    "credential row"
                ),
                code=ErrorCodeEnum.CONFIG_ERROR,
            )
        url = url.rstrip("/")
        if url.endswith(PATH_IMAGES_GENERATIONS):
            return url
        return f"{url}{PATH_IMAGES_GENERATIONS}"

    @staticmethod
    def _build_headers(*, credential: ProviderCredential) -> dict[str, str]:
        if not credential.api_key:
            raise NonRetryableProviderException(
                message="volcengine credential is missing api_key",
                code=ErrorCodeEnum.PROVIDER_AUTH_FAILED,
                status_code=HTTPStatus.UNAUTHORIZED,
            )
        return {
            HEADER_AUTHORIZATION: f"{AUTHORIZATION_BEARER_PREFIX}{credential.api_key}",
            HEADER_CONTENT_TYPE: CONTENT_TYPE_JSON,
        }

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
            return parse_response(
                body=response_body,
                provider_model=provider_model,
                aspect_ratio=request.aspect_ratio,
                canonical_size=canonical_size,
                quality=request.quality,
                response_format=request.response_format,
            )
        raise map_volcengine_response_to_exception(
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


def _write_providerpost_debug_file(
    *,
    request: ImageGenerationRequest,
    relay_context: RelayContext,
    target_url: str,
    headers: dict[str, str],
    body: dict[str, Any],
) -> None:
    """Persist the exact Volcengine JSON body about to be sent upstream.

    This is an opt-in smoke-test aid, controlled by
    ``IMAGE_PROVIDER_POST_DEBUG_DIR``. The file intentionally excludes
    ``Authorization`` so it can be attached to test reports without
    leaking provider credentials.
    """
    raw_dir = os.getenv(_PROVIDER_POST_DEBUG_DIR_ENV, "").strip()
    if not raw_dir:
        return

    try:
        root = Path(raw_dir)
        root.mkdir(parents=True, exist_ok=True)
        safe_request_id = _safe_path_token(request.request_id or relay_context.request_id)
        safe_trace_id = _safe_path_token(request.trace_id or relay_context.trace_id)
        output_dir = root / f"{safe_request_id}_{safe_trace_id}"
        output_dir.mkdir(parents=True, exist_ok=True)
        document = {
            "provider": "volcengine",
            "provider_post_is_native_upstream_body": True,
            "created_epoch_ms": int(time.time() * 1000),
            "trace_id": request.trace_id,
            "request_id": request.request_id,
            "hub_model_id": request.model_id,
            "provider_model": relay_context.provider_model,
            "capability": relay_context.capability.value,
            "method": "POST",
            "url": target_url,
            "headers": {
                key: value
                for key, value in headers.items()
                if key.lower() != HEADER_AUTHORIZATION.lower()
            },
            "provider_request_body": body,
        }
        (output_dir / _PROVIDER_POST_DEBUG_FILENAME).write_text(
            json.dumps(document, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    except Exception:  # noqa: BLE001 - debug capture must never break generation
        logger.exception("failed to write Volcengine providerpost debug file")


def _safe_path_token(value: str) -> str:
    return (
        "".join(ch if ch.isalnum() or ch in {"-", "_"} else "_" for ch in value)[:96] or "unknown"
    )
