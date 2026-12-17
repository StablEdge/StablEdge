"""Vertex AI ``google.genai.Client`` factory.

Migrated from ``vertex_ai_backend/app/gateways/vertex_image_gateway.py``
``_build_client``. Each request gets a fresh ``genai.Client`` instance:
the SDK does not enforce isolation between callers and we never want
two requests with different credentials to share a transport. The
factory does **not** cache the client on the instance; that is by
design (matches the Azure adapter's per-call ``httpx.AsyncClient``
shape and the source backend's behaviour).

Credential routing reads ``ProviderCredential.extra_config["credential_kind"]``
populated by ``EnvBackedImageApiKeySelector._select_vertex_ai_keys``:

* ``"api_key"``   → ``genai.Client(vertexai=True, api_key=<value>)``.
* ``"project_adc"`` → ``genai.Client(vertexai=True, project=..., location=...)``;
  ADC is honoured automatically when ``GOOGLE_APPLICATION_CREDENTIALS``
  is exported (the factory may set it as a defensive measure when the
  credential carries an explicit path).

Any other ``credential_kind`` value is a programming error and raises
a non-retryable ``CONFIG_ERROR``; the selector is the single source
of truth for credential shape.
"""

from __future__ import annotations

import logging
import os
from http import HTTPStatus
from typing import Any

from stabledge_mh.config.constants import DEFAULT_IMAGE_TIMEOUT_SECONDS, IMAGE_GENERATION_LOGGER
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.providers.image.vertex_ai.vertex_ai_constants import (
    CREDENTIAL_KIND_API_KEY,
    CREDENTIAL_KIND_PROJECT_ADC,
    VERTEX_PROJECT_ADC_PLACEHOLDER,
)

logger = logging.getLogger(IMAGE_GENERATION_LOGGER)


class VertexAIClientFactory:
    """Per-call ``google.genai.Client`` factory bound to a credential.

    The factory is stateless aside from configuration (request timeout
    is plumbed through ``RelayContext``; the SDK derives its own
    timeouts internally, so the value is logged for diagnostics today
    and reserved for direct propagation when google.genai exposes a
    public knob).
    """

    def __init__(self, *, default_timeout_seconds: int = DEFAULT_IMAGE_TIMEOUT_SECONDS) -> None:
        """
        :param default_timeout_seconds: timeout fallback when
            ``RelayContext.timeout_seconds`` is unset; mirrors
            ``Settings.vertex_ai_image_request_timeout_seconds``.
        """
        self._default_timeout_seconds = max(1, default_timeout_seconds)

    @property
    def default_timeout_seconds(self) -> int:
        return self._default_timeout_seconds

    def build(self, credential: ProviderCredential) -> Any:
        """Construct a ``genai.Client`` for the supplied credential.

        :raises NonRetryableProviderException: when the SDK is missing
            (``CONFIG_ERROR``), the credential lacks a recognised
            ``credential_kind`` (``CONFIG_ERROR``), or when the SDK
            constructor raises (``PROVIDER_AUTH_FAILED`` / 401).
        """
        try:
            from google import genai  # type: ignore[import-not-found]
        except ImportError as exc:  # pragma: no cover - environment issue
            raise NonRetryableProviderException(
                message=(
                    "google-genai SDK is not installed; "
                    "`uv pip install google-genai>=1.39` to enable vertex_ai"
                ),
                code=ErrorCodeEnum.CONFIG_ERROR,
                status_code=HTTPStatus.INTERNAL_SERVER_ERROR,
            ) from exc

        kind = self._credential_kind(credential)
        if kind == CREDENTIAL_KIND_API_KEY:
            return self._build_api_key_client(genai, credential)
        if kind == CREDENTIAL_KIND_PROJECT_ADC:
            return self._build_project_adc_client(genai, credential)

        raise NonRetryableProviderException(
            message=(
                f"vertex_ai credential extra_config.credential_kind is invalid: "
                f"{kind!r}; expected {CREDENTIAL_KIND_API_KEY!r} or "
                f"{CREDENTIAL_KIND_PROJECT_ADC!r}"
            ),
            code=ErrorCodeEnum.CONFIG_ERROR,
            status_code=HTTPStatus.INTERNAL_SERVER_ERROR,
        )

    @staticmethod
    def _credential_kind(credential: ProviderCredential) -> str:
        extra = credential.extra_config or {}
        if not isinstance(extra, dict):
            return ""
        kind = extra.get("credential_kind")
        return kind if isinstance(kind, str) else ""

    @staticmethod
    def _build_api_key_client(genai: Any, credential: ProviderCredential) -> Any:
        api_key = (credential.api_key or "").strip()
        if not api_key or api_key == VERTEX_PROJECT_ADC_PLACEHOLDER:
            raise NonRetryableProviderException(
                message=(
                    "vertex_ai credential is marked api_key mode but does not carry a usable secret"
                ),
                code=ErrorCodeEnum.PROVIDER_AUTH_FAILED,
                status_code=HTTPStatus.UNAUTHORIZED,
            )
        try:
            return genai.Client(vertexai=True, api_key=api_key)
        except Exception as exc:  # pragma: no cover - SDK-internal
            raise NonRetryableProviderException(
                message=(f"failed to initialise google.genai client with api_key: {exc}"),
                code=ErrorCodeEnum.PROVIDER_AUTH_FAILED,
                status_code=HTTPStatus.UNAUTHORIZED,
            ) from exc

    @classmethod
    def _build_project_adc_client(cls, genai: Any, credential: ProviderCredential) -> Any:
        extra = credential.extra_config or {}
        project_id = str(extra.get("project_id") or "").strip()
        location = str(extra.get("location") or "global").strip() or "global"
        if not project_id:
            raise NonRetryableProviderException(
                message=(
                    "vertex_ai project_adc credential is missing project_id; "
                    "set VERTEX_AI_PROJECT_ID in the environment"
                ),
                code=ErrorCodeEnum.CONFIG_ERROR,
                status_code=HTTPStatus.INTERNAL_SERVER_ERROR,
            )
        gac = extra.get("google_application_credentials")
        if isinstance(gac, str) and gac.strip():
            cls._propagate_gac(gac.strip())
        try:
            return genai.Client(vertexai=True, project=project_id, location=location)
        except Exception as exc:  # pragma: no cover - SDK-internal
            raise NonRetryableProviderException(
                message=(f"failed to initialise google.genai client with project ADC: {exc}"),
                code=ErrorCodeEnum.PROVIDER_AUTH_FAILED,
                status_code=HTTPStatus.UNAUTHORIZED,
            ) from exc

    @staticmethod
    def _propagate_gac(path: str) -> None:
        """Propagate ``google_application_credentials`` into the env.

        Mirrors ``vertex_ai_backend/app/core/settings.py::apply_runtime_env``:
        when the credential carries an explicit JSON path, set
        ``GOOGLE_APPLICATION_CREDENTIALS`` for downstream ADC pickup.
        Existing env values win — the factory never overwrites a
        value the operator has set deliberately.
        """
        existing = os.environ.get("GOOGLE_APPLICATION_CREDENTIALS")
        if existing:
            return
        os.environ["GOOGLE_APPLICATION_CREDENTIALS"] = path
        logger.debug("vertex_ai client_factory propagated GOOGLE_APPLICATION_CREDENTIALS")
