import logging
from pathlib import Path
from typing import Protocol

from stabledge_mh.config.constants import IMAGE_API_KEY_ID_PATTERN
from stabledge_mh.config.settings import Settings
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.models.provider_credential import ProviderCredential

from stabledge_mh.services.local_file_image_credential_loader import (
    LocalFileImageCredentialLoaderError,
    load_azure_openai_credentials_from_file,
)


_LOGGER = logging.getLogger("model_hub.image_credential_loader")

# Non-secret placeholder used for Vertex AI project + ADC mode. The
# google.genai SDK does not consume ``api_key`` in project mode, but
# ``ProviderCredential.api_key`` is non-optional; the placeholder
# preserves the dataclass contract while making it obvious in logs that
# the credential carries no actual secret material. The Vertex adapter MUST
# treat this string as a sentinel value and source authentication from
# ``extra_config["project_id"]`` / ``extra_config["location"]`` /
# ``GOOGLE_APPLICATION_CREDENTIALS`` instead. The value is intentionally
# unique enough to fail any test that mistakenly logs it as a real key.
_VERTEX_PROJECT_ADC_PLACEHOLDER: str = "__vertex_project_adc__"


class ImageApiKeySelector(Protocol):
    """Protocol for selecting image-provider API credentials.

    The protocol is intentionally separate from text-domain ``ApiKeySelector``
    because the image domain reads from settings env variables, not from
    the ``provider_api_key`` PG table. The SQL convergence will introduce a SqlAlchemy implementation reading ``provider_api_key``
    rows whose provider is in ``IMAGE_GENERATION_PROVIDERS`` / ``VISION_
    PROVIDERS``.

    The selector is consulted by
    :class:`ImageGenerationApplicationService` once the model registry
    has resolved the logical model. Callers pass the logical model
    identity (``model_id`` + ``provider_model_name``) so SQL-backed
    implementations can restrict the credential pool to that specific
    model — different provider models under the same provider may
    legitimately point at different deployment URLs / tenants and must
    not be mixed at the scheduler level. Env-backed implementations
    are provider-scoped by design and ignore the model identity inputs.
    """

    async def select_keys(
        self,
        provider: ProviderEnum,
        *,
        model_id: str | None = None,
        provider_model_name: str | None = None,
    ) -> list[ProviderCredential]:
        """Return all active credentials for a provider in priority order.

        :param provider: image-domain provider whose keys should be loaded.
        :param model_id: optional hub-side logical model slug. SQL-backed
            implementations restrict the credential pool to this model;
            ``None`` keeps the legacy provider-wide selection used by
            scripts and tests.
        :param provider_model_name: optional upstream provider model
            name. Combined with ``model_id`` it pins the selection to a
            specific provider deployment so e.g. two Azure deployments
            sharing one tenant do not bleed into each other.
        :return: ordered credentials for iterative retry.
        :raises ProviderException: when no usable credential is configured.
        """
        ...


class EnvBackedImageApiKeySelector(ImageApiKeySelector):
    """Env-backed image key selector.

    Maps ``ProviderEnum`` values to ``Settings`` field pairs
    (``<provider>_image_api_key`` + ``<provider>_image_base_url``). When a
    field stores a comma-separated list, each value becomes a separate
    credential to support priority-based key failover (the first value has
    the lowest numeric priority, i.e. highest preference).
    """

    def __init__(self, settings: Settings) -> None:
        """
        :param settings: settings instance carrying image-domain env values.
        """
        self._settings = settings

    async def select_keys(
        self,
        provider: ProviderEnum,
        *,
        model_id: str | None = None,
        provider_model_name: str | None = None,
    ) -> list[ProviderCredential]:
        # Env-backed credentials are keyed by provider, not by model: a
        # single set of <provider>_image_* env vars represents the
        # deployment regardless of which logical model the caller asked
        # for. The hub honours the protocol but intentionally ignores
        # the model-level scope here so the legacy single-deployment
        # contract is preserved bit-for-bit.
        del model_id, provider_model_name
        if provider == ProviderEnum.VOLCENGINE:
            keys = self._build_credentials(
                provider=ProviderEnum.VOLCENGINE,
                raw_keys=self._settings.volcengine_image_api_key,
                base_url=self._settings.volcengine_image_base_url,
            )
        elif provider == ProviderEnum.AZURE_OPENAI:
            keys = self._select_azure_openai_keys()
        elif provider == ProviderEnum.VERTEX_AI:
            keys = self._select_vertex_ai_keys()
        else:
            keys = []

        if not keys:
            raise ProviderException(
                message=(
                    f"no active image api keys for provider: {provider.value}; "
                    f"configure the matching <provider>_image_api_key env var"
                ),
                code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            )
        return keys

    def _select_azure_openai_keys(self) -> list[ProviderCredential]:
        """Resolve Azure OpenAI image credentials.

        Loading order:

        1. ``AZURE_OPENAI_IMAGE_CREDENTIAL_FILE`` env points at a 4-line
           credential file. Successful parse becomes the credential list.
        2. When the file is missing / malformed / empty, fall back to
           ``AZURE_OPENAI_IMAGE_API_KEY`` env (single key). The fallback
           uses an empty ``base_url`` because an Azure deployment URL
           cannot be inferred from a bare API key; the Azure adapter
           will surface this as an unactionable configuration.
        """
        credential_file = (self._settings.azure_openai_image_credential_file or "").strip()
        if credential_file:
            try:
                creds = load_azure_openai_credentials_from_file(Path(credential_file))
            except LocalFileImageCredentialLoaderError as exc:
                _LOGGER.warning(
                    "azure_openai image credential file at %s could not be parsed: %s; "
                    "falling back to AZURE_OPENAI_IMAGE_API_KEY env",
                    credential_file,
                    exc,
                )
            else:
                if creds:
                    return self._with_azure_auth_mode(creds)

        return self._with_azure_auth_mode(
            self._build_credentials(
                provider=ProviderEnum.AZURE_OPENAI,
                raw_keys=self._settings.azure_openai_image_api_key,
                base_url="",
            )
        )

    def _select_vertex_ai_keys(self) -> list[ProviderCredential]:
        """Resolve Vertex AI image credentials.

        Loading order (transitional; the SQL convergence deprecates
        both branches):

        1. **API-key mode**: ``VERTEX_AI_IMAGE_API_KEY`` env (single key
           or comma-separated list). Each key becomes a
           ``ProviderCredential`` with ``api_key=<key>``,
           ``base_url=""`` and ``extra_config={"credential_kind":
           "api_key"}``.
        2. **Project + ADC mode**: ``VERTEX_AI_PROJECT_ID`` set
           (``VERTEX_AI_LOCATION`` defaults to ``"global"``).
           ``GOOGLE_APPLICATION_CREDENTIALS`` should point at the
           service account JSON; ``api_key`` is the non-secret
           placeholder ``__vertex_project_adc__`` (matching the
           project mode contract locked in plan §6.3).

        Both modes can coexist if API key is set; the API-key mode wins
        because it is the simplest deployment shape.
        """
        api_key_keys = self._build_credentials(
            provider=ProviderEnum.VERTEX_AI,
            raw_keys=self._settings.vertex_ai_image_api_key,
            base_url="",
            extra_config={"credential_kind": "api_key"},
        )
        if api_key_keys:
            return api_key_keys

        project_id = (self._settings.vertex_ai_project_id or "").strip()
        if not project_id:
            return []

        location = (self._settings.vertex_ai_location or "global").strip() or "global"
        gac = (self._settings.google_application_credentials or "").strip() or None
        return [
            ProviderCredential(
                provider=ProviderEnum.VERTEX_AI,
                api_key=_VERTEX_PROJECT_ADC_PLACEHOLDER,
                priority=0,
                key_id=IMAGE_API_KEY_ID_PATTERN.format(
                    provider=ProviderEnum.VERTEX_AI.value, index=0
                ),
                base_url="",
                extra_config={
                    "credential_kind": "project_adc",
                    "project_id": project_id,
                    "location": location,
                    "google_application_credentials": gac,
                },
            )
        ]


    @staticmethod
    def _build_credentials(
        *,
        provider: ProviderEnum,
        raw_keys: str | None,
        base_url: str,
        extra_config: dict | None = None,
    ) -> list[ProviderCredential]:
        if not raw_keys:
            return []
        cleaned = [token.strip() for token in raw_keys.split(",") if token.strip()]
        if not cleaned:
            return []
        return [
            ProviderCredential(
                provider=provider,
                api_key=token,
                priority=index,
                key_id=IMAGE_API_KEY_ID_PATTERN.format(provider=provider.value, index=index),
                base_url=base_url,
                extra_config=dict(extra_config) if extra_config is not None else None,
            )
            for index, token in enumerate(cleaned)
        ]

    def _with_azure_auth_mode(
        self, credentials: list[ProviderCredential]
    ) -> list[ProviderCredential]:
        auth_mode = getattr(self._settings, "azure_openai_image_auth_mode", "api-key")
        normalized = auth_mode if auth_mode in {"api-key", "bearer"} else "api-key"
        for credential in credentials:
            extra = dict(credential.extra_config or {})
            extra["auth_mode"] = normalized
            credential.extra_config = extra
        return credentials
