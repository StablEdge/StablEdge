"""Config-backed model routing and credential resolution for the LLM services.

* :class:`LiteModelConfigRepository` implements
  :class:`app.repo.model_config_repository.ModelConfigRepository` from the
  active ``config.yaml``: provider = the runtime row's provider, runtime =
  the provider entry's ``type``.
* :class:`LiteCredentialResolver` has the signature of
  :class:`app.services.credential_resolver.CredentialResolver`. It resolves
  keys of the **provider entry the model points at** (not by provider /
  runtime), so two entries of the same type never share keys, and only
  hands out keys whose trust list contains the provider's effective origin
  (§4.6 "Key 绑定地址").
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol

from stabledge_mh.config.constants import (
    LLM_DEFAULT_TEMPERATURE,
    LLM_DEFAULT_TIMEOUT_MS,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.model_status_enum import ModelStatusEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.enums.sampling_policy_enum import SamplingPolicy
from stabledge_mh.domain.enums.tool_schema_policy_enum import ToolSchemaPolicy
from stabledge_mh.domain.exceptions.base_exception import AppBaseException
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.models.provider_credential import AnthropicApiAuth, ProviderCredential
from stabledge_mh.domain.models.thinking_efforts import parse_thinking_efforts
from stabledge_mh.lite.capability_fields import (
    ENTRY_SUPPORTS_TOOLS,
    ENTRY_USER_OVERRIDES,
    FIELD_INPUT_MODALITIES,
    FIELD_MAX_OUTPUT_TOKENS,
    FIELD_TOOLS,
    FIELD_VISION,
    canonical_field,
    entry_is_multimodal,
)
from stabledge_mh.lite.capability_table import capability_table
from stabledge_mh.lite.config_model import (
    AUTH_STYLE_BEARER,
    LiteConfig,
    LiteModelEntry,
    LiteProviderEntry,
)
from stabledge_mh.lite.config_schemas import PROTOCOL_ANTHROPIC_MESSAGES, protocol_of
from stabledge_mh.lite.config_store import ConfigStore
from stabledge_mh.lite.constants import MODALITY_LLM, MODALITY_VOICE, ORIGIN_NOT_TRUSTED
from stabledge_mh.lite.credentials import CredentialBroker
from stabledge_mh.lite.media_types import media_base_url, media_type_spec
from stabledge_mh.lite.origins import TrustStore, origin_of_url
from stabledge_mh.lite.provider_presets import (
    inherited_efforts,
    preset_catalog,
    provider_controls,
    provider_wire_rules,
)
from stabledge_mh.lite.voice_types import voice_type_spec
from stabledge_mh.providers.llm.max_tokens_policy import fallback_max_tokens
from stabledge_mh.providers.llm.provider_runtime_catalog import ProviderRuntimeSpec
from stabledge_mh.providers.llm.provider_runtime_catalog_lookup import active_specs
from stabledge_mh.repo.model_config_repository import ModelConfigRecord
from stabledge_mh.services.model_registry_service import RegisteredModel
from stabledge_mh.services.provider_endpoint_url_resolver import ProviderEndpoint
from stabledge_mh.services.upstream_quota_key_cooldown import get_upstream_quota_key_cooldown

PROVIDER_STATUS_OK = "ok"
PROVIDER_STATUS_DISABLED = "disabled"
PROVIDER_STATUS_ERROR = "error"
PROVIDER_STATUS_PENDING_TRUST = "pending_trust"
PROVIDER_ERROR_NO_ENABLED_KEY = "NO_ENABLED_KEY"
PROVIDER_ERROR_UNSUPPORTED_TYPE = "UNSUPPORTED_TYPE"
PROVIDER_ERROR_NO_BASE_URL = "NO_BASE_URL"
_MS_PER_SECOND = 1000
# A key waiting for the user's approval is not a transient fault.
_ORIGIN_NOT_TRUSTED_HTTP_STATUS = 503


def runtime_spec_for_type(provider_type: str) -> ProviderRuntimeSpec | None:
    for spec in active_specs():
        if spec.runtime == provider_type:
            return spec
    return None


def type_serves_modality(provider_type: str, modality: str) -> bool:
    """LLM calls need a runtime row, speech recognition a voice row, image / video a media row."""
    if modality == MODALITY_LLM:
        return runtime_spec_for_type(provider_type) is not None
    if modality == MODALITY_VOICE:
        return voice_type_spec(provider_type) is not None
    media = media_type_spec(provider_type)
    return media is not None and media.modality == modality


def is_served_type(provider_type: str) -> bool:
    """Some modality of this build can call providers of this type."""
    return (
        runtime_spec_for_type(provider_type) is not None
        or voice_type_spec(provider_type) is not None
        or media_type_spec(provider_type) is not None
    )


class CredentialTarget(Protocol):
    """What a credential is stamped with: the adapter key and the LLM runtime (``None``: none)."""

    @property
    def provider(self) -> ProviderEnum: ...

    @property
    def runtime(self) -> str | None: ...


def effective_base_url(provider: LiteProviderEntry) -> str | None:
    """``base_url`` from the file, else the runtime row's ``default_base_url`` (§11 Q3).

    Voice types have no default: their servers are self-hosted or user-chosen.
    Media types answer from their row (fixed SDK origins, ``{location}`` filled in).
    """
    media = media_type_spec(provider.type)
    if media is not None:
        return media_base_url(media, provider)
    if provider.base_url:
        return provider.base_url
    spec = runtime_spec_for_type(provider.type)
    return spec.default_base_url if spec is not None else None


def effective_origin(provider: LiteProviderEntry) -> str | None:
    """``scheme://host[:port]`` requests of this provider go to (what trust lists hold)."""
    base_url = effective_base_url(provider)
    return origin_of_url(base_url) if base_url else None


def effective_origins(provider: LiteProviderEntry) -> tuple[str, ...]:
    """Every origin this provider's requests go to under the current ``config``.

    What the provider read / save responses show and the host asks the user to
    confirm; the trust check before a request uses the same function, so the
    two never disagree. Today every type sends to one origin (``()`` when
    none can be computed); a type that talks to several would list them all.
    """
    origin = effective_origin(provider)
    return (origin,) if origin is not None else ()


@dataclass(frozen=True, slots=True)
class BlockedKey:
    """An enabled key with a secret that is not trusted for the provider's origin."""

    key_ref: str
    origin: str | None

    def to_dict(self) -> dict[str, str | None]:
        return {"key_ref": self.key_ref, "origin": self.origin}


class OriginNotTrustedError(AppBaseException):
    """Every usable key of the provider waits for the user to approve its origin."""

    def __init__(self, provider_id: str, blocked: list[BlockedKey]) -> None:
        first = blocked[0]
        super().__init__(
            code=ORIGIN_NOT_TRUSTED,
            message=(
                f"provider '{provider_id}': key {first.key_ref} is not approved for "
                f"{first.origin or 'its base_url'}; confirm the address in the desktop "
                "settings first"
            ),
            status_code=_ORIGIN_NOT_TRUSTED_HTTP_STATUS,
        )
        self.provider_id = provider_id
        self.blocked = blocked

    def details(self) -> dict[str, Any]:
        first = self.blocked[0]
        return {
            "category": ORIGIN_NOT_TRUSTED,
            "provider_id": self.provider_id,
            "key_ref": first.key_ref,
            "origin": first.origin,
            "blocked": [item.to_dict() for item in self.blocked],
        }


def _model_status(model: LiteModelEntry, provider: LiteProviderEntry | None) -> ModelStatusEnum:
    if model.enabled and provider is not None and provider.enabled:
        return ModelStatusEnum.ACTIVE
    return ModelStatusEnum.DISABLED


def declared_max_output_tokens(provider_type: str, options: dict[str, Any]) -> int | None:
    """The model's output cap: its own ``max_output_tokens``, else the local table's.

    The table is read at request time too, so an entry added before the table
    knew the cap still gets it; a user who cleared the field on purpose (listed
    in ``user_overrides``) keeps it unset. ``None``: unknown (P-036b).
    """
    value = options.get(FIELD_MAX_OUTPUT_TOKENS)
    if _positive_int(value):
        return int(value)
    overrides = options.get(ENTRY_USER_OVERRIDES)
    if isinstance(overrides, list) and FIELD_MAX_OUTPUT_TOKENS in overrides:
        return None
    name = options.get("provider_model_name")
    if not isinstance(name, str) or not name:
        return None
    looked_up = capability_table().lookup(provider_type, name).get(FIELD_MAX_OUTPUT_TOKENS)
    return int(looked_up) if _positive_int(looked_up) else None


# Where the model view's ``effective_max_output_tokens`` comes from (P-040).
MAX_OUTPUT_SOURCE_USER = "user"
MAX_OUTPUT_SOURCE_TABLE = "table"
MAX_OUTPUT_SOURCE_CONTEXT_HALF = "context_half"
MAX_OUTPUT_SOURCE_UPSTREAM_DEFAULT = "upstream_default"


def requires_max_tokens(spec: ProviderRuntimeSpec) -> bool:
    """Whether the row's wire protocol makes ``max_tokens`` a required field."""
    return protocol_of(spec) == PROTOCOL_ANTHROPIC_MESSAGES


def resolved_max_output_tokens(
    provider_type: str, options: dict[str, Any]
) -> tuple[int | None, str | None]:
    """``max_tokens`` a call without a caller value sends, and where it comes from.

    Same order as the request path: the declared cap (:func:`model_max_output_tokens`),
    else half the context window on protocols that require the field, else
    nothing (the upstream default). ``(None, None)`` for a type with no LLM
    runtime row. The per-request clip to ``window - input`` is not shown.
    """
    spec = runtime_spec_for_type(provider_type)
    if spec is None:
        return None, None
    value, source = model_max_output_tokens(provider_type, options)
    if value is not None:
        return value, source
    if requires_max_tokens(spec):
        return fallback_max_tokens(_context_window(options)), MAX_OUTPUT_SOURCE_CONTEXT_HALF
    return None, MAX_OUTPUT_SOURCE_UPSTREAM_DEFAULT


def model_max_output_tokens(
    provider_type: str, options: dict[str, Any]
) -> tuple[int | None, str | None]:
    """The cap the model data gives a request, and its source (``user`` / ``table``).

    The user's own value is sent as is. A declared cap (the entry's value from
    discovery, or the local table) is the upstream's output limit, not a wish:
    it is sent as ``min(limit, half the context window)`` (P-040). ``(None,
    None)`` when nothing is declared.
    """
    declared = declared_max_output_tokens(provider_type, options)
    if declared is None:
        return None, None
    overrides = options.get(ENTRY_USER_OVERRIDES)
    if (
        _positive_int(options.get(FIELD_MAX_OUTPUT_TOKENS))
        and isinstance(overrides, list)
        and FIELD_MAX_OUTPUT_TOKENS in overrides
    ):
        return declared, MAX_OUTPUT_SOURCE_USER
    capped = min(declared, fallback_max_tokens(_context_window(options)))
    return capped, MAX_OUTPUT_SOURCE_TABLE


def _context_window(options: dict[str, Any]) -> int | None:
    window = options.get("context_window")
    return int(window) if _positive_int(window) else None


def model_thinking_efforts(
    provider: LiteProviderEntry, options: dict[str, Any]
) -> list[dict[str, Any]] | None:
    """The entry's own ``thinking_efforts``, else the connection-level menu.

    Inherited only by a thinking model (``has_thinking``) with no list of its
    own whose user did not clear the list on purpose (``user_overrides``).
    """
    own = options.get("thinking_efforts")
    if own:
        return own if isinstance(own, list) else None
    overrides = options.get(ENTRY_USER_OVERRIDES)
    if not options.get("has_thinking") or (
        isinstance(overrides, list) and "thinking_efforts" in overrides
    ):
        return None
    return inherited_efforts(preset_catalog(), provider)


def declared_image_input(provider_type: str, options: dict[str, Any]) -> bool | None:
    """Publish the entry's declaration or, for older entries, the local table's.

    An intentional clear suppresses lookup. A missing declaration stays unknown:
    only an explicit denial should prevent the client from sending an image.
    """
    declared = entry_is_multimodal(options)
    if declared is not None:
        return declared
    overrides = options.get(ENTRY_USER_OVERRIDES)
    if isinstance(overrides, list) and any(
        canonical_field(key) in {FIELD_VISION, FIELD_INPUT_MODALITIES}
        for key in overrides
        if isinstance(key, str)
    ):
        return None
    name = options.get("provider_model_name")
    if not isinstance(name, str) or not name:
        return None
    return entry_is_multimodal(capability_table().lookup(provider_type, name))


def declared_supports_tools(provider_type: str, options: dict[str, Any]) -> bool:
    """Function calling of a model entry: its own ``supports_tools``, else the table's.

    Same order as :func:`declared_max_output_tokens`: a boolean on the entry
    (a hand-set value is stored there) wins; an entry without one reads the
    local table at request time unless the user cleared the field on purpose.
    Only an explicit ``false`` says no; unknown means supported (P-038).
    """
    value = options.get(ENTRY_SUPPORTS_TOOLS)
    if isinstance(value, bool):
        return value
    overrides = options.get(ENTRY_USER_OVERRIDES)
    if isinstance(overrides, list) and (
        ENTRY_SUPPORTS_TOOLS in overrides or FIELD_TOOLS in overrides
    ):
        return True
    name = options.get("provider_model_name")
    if not isinstance(name, str) or not name:
        return True
    return capability_table().lookup(provider_type, name).get(FIELD_TOOLS) is not False


def _positive_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def model_record_from_config(config: LiteConfig, model_id: str) -> ModelConfigRecord | None:
    """Project one LLM model entry onto the server routing record."""
    model = config.model(model_id)
    if model is None or model.modality != MODALITY_LLM:
        return None
    provider = config.provider(model.provider)
    spec = runtime_spec_for_type(provider.type) if provider is not None else None
    if provider is None or spec is None:
        return None
    options = model.config
    timeout_ms = options.get("timeout_ms")
    if timeout_ms is None and provider.timeout_seconds is not None:
        timeout_ms = provider.timeout_seconds * _MS_PER_SECOND
    # No declared cap: no default either. A guess above the upstream's limit
    # gets the call rejected; builders apply the protocol rule (P-036b).
    max_output_tokens = model_max_output_tokens(provider.type, options)[0]
    return ModelConfigRecord(
        uuid=None,
        provider=spec.provider,
        provider_model_name=str(options["provider_model_name"]),
        status=_model_status(model, provider),
        timeout_seconds=int(timeout_ms or LLM_DEFAULT_TIMEOUT_MS) // _MS_PER_SECOND,
        default_temperature=float(options.get("temperature", LLM_DEFAULT_TEMPERATURE)),
        default_max_tokens=max_output_tokens,
        supports_temperature_override=bool(options.get("supports_temperature", True)),
        supports_thinking=bool(options.get("has_thinking", False)),
        supports_thinking_disabled=bool(options.get("supports_thinking_disabled", False)),
        thinking_forced=bool(options.get("thinking_forced", False)),
        default_thinking=bool(options.get("default_thinking", False)),
        thinking_efforts=parse_thinking_efforts(model_thinking_efforts(provider, options)),
        thinking_display=options.get("thinking_display"),
        runtime=spec.runtime,
        sampling_policy=SamplingPolicy(
            options.get("sampling_policy", SamplingPolicy.UNRESTRICTED.value)
        ),
        tool_schema_policy=ToolSchemaPolicy(
            options.get("tool_schema_policy", ToolSchemaPolicy.PASSTHROUGH.value)
        ),
        api_pool_uuid=None,
        context_window_tokens=options.get("context_window"),
        thinking_switch=provider_controls(preset_catalog(), provider)[0],
        max_output_tokens=max_output_tokens,
        wire_rules=provider_wire_rules(preset_catalog(), provider, options),
    )


class LiteModelConfigRepository:
    def __init__(self, store: ConfigStore) -> None:
        self._store = store

    async def get_by_model_id(self, model_id: str) -> ModelConfigRecord | None:
        return model_record_from_config(self._store.current, model_id)


class NullProviderApiKeyRepository:
    """Satisfies :class:`ApiKeySelector`'s constructor; the Me core never reads it.

    All text services resolve keys through :class:`LiteCredentialResolver`.
    """

    async def get_active_keys(
        self,
        provider: object,
        runtime: str | None = None,
        runtime_filter: bool = False,
    ) -> list[ProviderCredential]:
        return []


def _anthropic_auth(auth_style: str) -> AnthropicApiAuth:
    return "bearer" if auth_style == AUTH_STYLE_BEARER else "x_api_key"


class LiteCredentialResolver:
    def __init__(self, store: ConfigStore, broker: CredentialBroker, trust: TrustStore) -> None:
        self._store = store
        self._broker = broker
        self._trust = trust

    async def resolve(
        self,
        model: RegisteredModel,
        *,
        company_uuid: str | None,
        endpoint: ProviderEndpoint | None,
        at_utc: datetime | None = None,
    ) -> list[ProviderCredential]:
        config = self._store.current
        entry = config.model(model.model_id)
        provider = config.provider(entry.provider) if entry is not None else None
        if provider is None or not effective_base_url(provider):
            raise ProviderException(
                message=f"no provider configured for model: {model.model_id}",
                code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            )
        credentials, blocked = self.credentials_for(provider, model)
        if not credentials:
            if blocked:
                raise OriginNotTrustedError(provider.id, blocked)
            raise ProviderException(
                message=f"no enabled key available for provider: {provider.id}",
                code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            )
        ordered = sorted(credentials, key=lambda item: item.priority)
        return get_upstream_quota_key_cooldown().deprioritize(ordered)

    def pinned_credential(
        self, provider: LiteProviderEntry, key_ref: str, model: RegisteredModel
    ) -> ProviderCredential:
        """The one credential of ``key_ref`` (enabled or not) for a connection test.

        The trust rule still holds: an unapproved origin never gets the secret.

        :raises OriginNotTrustedError: the key is not approved for the provider's origin.
        :raises ProviderException: the key is not in the entry or its secret is unavailable.
        """
        base_url = effective_base_url(provider) or ""
        origin = origin_of_url(base_url) if base_url else None
        index = next((pos for pos, key in enumerate(provider.keys) if key.key_ref == key_ref), None)
        if index is None:
            raise ProviderException(
                message=f"key {key_ref} is not configured for provider: {provider.id}",
                code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            )
        if origin is None or not self._trust.is_trusted(key_ref, origin):
            raise OriginNotTrustedError(provider.id, [BlockedKey(key_ref, origin)])
        secret = self._broker.get(key_ref)
        if secret is None:
            raise ProviderException(
                message=f"the secret of key {key_ref} is not available",
                code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            )
        return ProviderCredential(
            provider=model.provider,
            api_key=secret,
            priority=provider.keys[index].priority,
            key_id=f"{provider.id}:{index}",
            base_url=base_url,
            anthropic_api_auth=_anthropic_auth(provider.auth_style),
            runtime=model.runtime,
        )

    def credentials_for(
        self, provider: LiteProviderEntry, model: CredentialTarget
    ) -> tuple[list[ProviderCredential], list[BlockedKey]]:
        """Usable credentials, plus keys held back because their origin is not trusted.

        Keyless endpoints (``auth_style: none``, loopback / private only) send
        nothing secret and skip the trust check.
        """
        base_url = effective_base_url(provider) or ""
        origin = origin_of_url(base_url) if base_url else None
        auth = _anthropic_auth(provider.auth_style)
        if not provider.needs_key:
            return [
                ProviderCredential(
                    provider=model.provider,
                    api_key="",
                    priority=0,
                    key_id=f"{provider.id}:none",
                    base_url=base_url,
                    anthropic_api_auth=auth,
                    runtime=model.runtime,
                )
            ], []
        result: list[ProviderCredential] = []
        blocked: list[BlockedKey] = []
        for index, key in enumerate(provider.keys):
            if not key.enabled:
                continue
            if origin is None or not self._trust.is_trusted(key.key_ref, origin):
                # Held back: only reported (for status / the error), never handed out.
                if self._broker.has(key.key_ref):
                    blocked.append(BlockedKey(key.key_ref, origin))
                continue
            secret = self._broker.get(key.key_ref)
            if secret is None:
                continue
            result.append(
                ProviderCredential(
                    provider=model.provider,
                    api_key=secret,
                    priority=key.priority,
                    key_id=f"{provider.id}:{index}",
                    base_url=base_url,
                    anthropic_api_auth=auth,
                    runtime=model.runtime,
                )
            )
        return result, blocked


def provider_status(
    provider: LiteProviderEntry, broker: CredentialBroker, trust: TrustStore
) -> tuple[str, dict[str, Any] | None]:
    """``(status, last_error)`` as in contract v0.2 §2.1 plus Me's ``pending_trust``.

    ``pending_trust``: every enabled key with a secret waits for the user to
    approve the provider's effective origin; ``last_error`` names the first
    one and lists all in ``blocked``.
    """
    if not provider.enabled:
        return PROVIDER_STATUS_DISABLED, None
    if not is_served_type(provider.type):
        return PROVIDER_STATUS_ERROR, {
            "category": PROVIDER_ERROR_UNSUPPORTED_TYPE,
            "message": f"provider type '{provider.type}' is not served by this core",
        }
    origin = effective_origin(provider)
    if origin is None:
        return PROVIDER_STATUS_ERROR, {
            "category": PROVIDER_ERROR_NO_BASE_URL,
            "message": "no base_url configured and the type has no default",
        }
    if not provider.needs_key:
        return PROVIDER_STATUS_OK, None
    available = [key for key in provider.keys if key.enabled and broker.has(key.key_ref)]
    if not available:
        return PROVIDER_STATUS_ERROR, {
            "category": PROVIDER_ERROR_NO_ENABLED_KEY,
            "message": "no enabled key with an available secret",
        }
    if any(trust.is_trusted(key.key_ref, origin) for key in available):
        return PROVIDER_STATUS_OK, None
    blocked = [BlockedKey(key.key_ref, origin) for key in available]
    return PROVIDER_STATUS_PENDING_TRUST, {
        "category": ORIGIN_NOT_TRUSTED,
        "key_ref": blocked[0].key_ref,
        "origin": origin,
        "message": f"key {blocked[0].key_ref} is not approved for {origin}",
        "blocked": [item.to_dict() for item in blocked],
    }


__all__ = [
    "PROVIDER_STATUS_PENDING_TRUST",
    "BlockedKey",
    "LiteCredentialResolver",
    "OriginNotTrustedError",
    "effective_base_url",
    "effective_origin",
    "effective_origins",
    "CredentialTarget",
    "declared_image_input",
    "declared_max_output_tokens",
    "model_max_output_tokens",
    "model_thinking_efforts",
    "declared_supports_tools",
    "is_served_type",
    "type_serves_modality",
    "LiteModelConfigRepository",
    "NullProviderApiKeyRepository",
    "model_record_from_config",
    "provider_status",
    "runtime_spec_for_type",
]
