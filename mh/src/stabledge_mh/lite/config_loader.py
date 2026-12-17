"""Parse and validate ``config.yaml`` with file line numbers (alignment draft §3.2-§3.5).

Validation never raises for content problems: it returns every issue with a
JSON Pointer path and a line so the Agent (through the desktop's read-only
check tool) and the settings page can point at the exact spot. Any error
makes the whole document invalid; warnings never block loading.
"""

from __future__ import annotations

import ipaddress
import re
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal, InvalidOperation
from typing import TYPE_CHECKING, Any
from urllib.parse import urlparse

import yaml

from stabledge_mh.domain.enums.sampling_policy_enum import SamplingPolicy
from stabledge_mh.domain.enums.tool_schema_policy_enum import ToolSchemaPolicy
from stabledge_mh.domain.models.thinking_efforts import (
    ThinkingEffortsValidationError,
    validate_thinking_efforts_payload,
)
from stabledge_mh.domain.models.wire_rules import parse_wire_rules
from stabledge_mh.lite.capability_fields import (
    CAPABILITY_FIELDS,
    ENTRY_FIELD_SOURCES,
    ENTRY_USER_OVERRIDES,
    INPUT_MODALITIES,
    MODEL_ENTRY_FIELDS,
    SOURCES,
    canonical_field,
    parse_effort_wire,
    parse_thinking_switch,
)
from stabledge_mh.lite.config_model import (
    AUTH_STYLE_BEARER,
    AUTH_STYLE_NONE,
    AUTH_STYLES,
    ISSUE_SEVERITY_WARNING,
    ConfigIssue,
    LiteConfig,
    LiteKeyEntry,
    LiteModelEntry,
    LiteModelPricing,
    LiteProviderEntry,
    LiteServerSettings,
)
from stabledge_mh.lite.constants import (
    CONFIG_SCHEMA_VERSION,
    MODALITIES,
    MODALITY_IMAGE,
    MODALITY_LLM,
    MODALITY_VIDEO,
    MODALITY_VOICE,
)
from stabledge_mh.lite.media_types import (
    MEDIA_AUTH_STYLES,
    MEDIA_CONFIG_KEYS,
    media_type_spec,
    media_types,
    validate_media_model_config,
    validate_media_provider_fields,
)
from stabledge_mh.lite.pricing_time_bands import (
    ALL_WEEKDAYS,
    TIME_BAND_FIELDS,
    TIME_BAND_MULTIPLIER_KEY,
    TIME_BAND_MULTIPLIER_MAX,
    TIME_BANDS_FIELDS,
    TIME_BANDS_KEY,
    TIME_WINDOW_FIELDS,
    TimeWindow,
    parse_hhmm,
    spans_overlap,
    valid_zone,
)
from stabledge_mh.lite.voice_types import (
    VOICE_CONFIG_KEYS,
    validate_voice_config,
    voice_type_spec,
    voice_types,
)
from stabledge_mh.providers.llm.provider_runtime_catalog_lookup import active_specs
from stabledge_mh.services.cache_capability import cache_capability_for_value
from stabledge_mh.services.prompt_cache_policy import (
    PROMPT_CACHE_CONFIG_KEY,
    PROMPT_CACHE_TTL_1H,
    PromptCacheDeclarationError,
    parse_prompt_cache_declaration,
    validate_prompt_cache_declaration_for_mode,
)

if TYPE_CHECKING:
    from stabledge_mh.lite.legacy_types import LegacyTarget

# Warning rule of an entry whose retired type is read as its replacement (T5).
LEGACY_TYPE_RULE = "legacy_type"

# ----- identifiers -----
_PROVIDER_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
_MODEL_ID_RE = re.compile(r"^[A-Za-z0-9._:-]{1,100}$")
KEY_REF_RE = re.compile(r"^[a-z][a-z0-9_]*:[A-Za-z0-9._/@-]{1,200}$")
_CURRENCY_RE = re.compile(r"^[A-Z]{3}$")
_NAME_MAX = 100
_NOTE_MAX = 500
DESCRIPTION_MAX = 500
_KEYS_PER_PROVIDER_MAX = 50

# YAML 1.1 reads unquoted on / off / yes / no / true / false as booleans, so a
# provider id ``off`` arrives as ``False``. Text fields that got one say so.
_YAML_BOOL_HINT = (
    "YAML reads unquoted on / off / yes / no / true / false as a boolean; "
    'put the value in quotes, for example "off"'
)


def _not_a_string(value: Any) -> str:
    """Message for a text field holding ``value`` (with the YAML hint for a boolean)."""
    if isinstance(value, bool):
        return f"must be a non-empty string; {_YAML_BOOL_HINT}"
    return "must be a non-empty string"


def _zoned_iso_time(text: str) -> bool:
    """``text`` is an ISO 8601 date-time with a zone (``Z`` or an offset)."""
    try:
        moment = datetime.fromisoformat(text.strip())
    except ValueError:
        return False
    return "T" in text and moment.tzinfo is not None


# ----- plaintext secret detection (§3.2: refuse to load) -----
_SECRET_FIELD_NAMES: frozenset[str] = frozenset(
    {"secret", "api_key", "apikey", "password", "token", "access_key", "secret_key"}
)
_SECRET_VALUE_RE = re.compile(r"^(?:sk[-_][A-Za-z0-9_-]{16,}|[A-Za-z0-9_-]{40,})$")

# ----- top-level shape -----
_TOP_KEYS = frozenset({"schema_version", "server", "providers", "models"})
_SERVER_KEYS = frozenset(
    {
        "task_retention_days",
        "usage_log",
        "usage_retention_days",
        "display_currency",
        "max_request_body_mib",
    }
)
_PROVIDER_KEYS = frozenset(
    {"id", "type", "name", "enabled", "config", "keys", "preset", "connection"}
)
_PRESET_REF_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,40}$")
_PROVIDER_CONFIG_KEYS = frozenset({"base_url", "auth_style", "timeout_seconds"})
# LLM entries only (P-005 fields r1 §4): override the preset connection's values.
_THINKING_CONTROL_KEYS = frozenset({"thinking_switch", "effort_wire", "wire_rules"})
# LLM entries only: cache durations the instance allows, pool shape.
_LLM_PROVIDER_CONFIG_KEYS = _THINKING_CONTROL_KEYS | {PROMPT_CACHE_CONFIG_KEY}
_KEY_ENTRY_KEYS = frozenset({"key_ref", "priority", "enabled"})
_MODEL_KEYS = frozenset(
    {
        "model_id",
        "display_name",
        "description",
        "modality",
        "provider",
        "enabled",
        "config",
        "pricing",
    }
)

# ----- llm model config (contract v0.2 §1.2 + existing model_config capability columns) -----
_REASONING_SURFACES = frozenset({"none", "thinking", "reasoning", "both"})
_THINKING_DISPLAYS = frozenset({"summarized", "omitted"})
_LLM_BOOL_KEYS = frozenset(
    {
        "is_multimodal",
        "has_thinking",
        "supports_thinking_disabled",
        "thinking_forced",
        "default_thinking",
        "supports_temperature",
        "supports_tools",
        # P-034: false = not for chat or titles (no menu entry; file / table only).
        "supports_chat",
    }
)
# Capability values that may be null (= not known; the runtime uses its default).
_LLM_NULLABLE_KEYS = MODEL_ENTRY_FIELDS
_LLM_INT_RANGES: dict[str, tuple[int, int]] = {
    "context_window": (1024, 10_000_000),
    "max_output_tokens": (1, 1_000_000),
    "timeout_ms": (5_000, 900_000),
}
# The provider's own price as its model list last gave it (Me writes it;
# the runtime and billing never read it). "Revert to the provider's price"
# copies it into ``pricing``.
ENTRY_UPSTREAM_PRICING = "upstream_pricing"
_UPSTREAM_PRICING_KEYS = frozenset({"currency", "input", "output", "cache_read", "fetched_at"})
_LLM_CONFIG_KEYS = frozenset(
    {
        "provider_model_name",
        "temperature",
        "thinking_efforts",
        "reasoning_surface",
        "thinking_display",
        "sampling_policy",
        "tool_schema_policy",
        "input_modalities",
        "wire_rules",
        ENTRY_USER_OVERRIDES,
        ENTRY_FIELD_SOURCES,
        ENTRY_UPSTREAM_PRICING,
    }
    | _LLM_BOOL_KEYS
    | frozenset(_LLM_INT_RANGES)
)

# ``user_overrides`` names that are not capability fields: the client marks a
# hand-set price so its own sync skips it (the core never writes ``pricing``).
_USER_OVERRIDE_EXTRA_NAMES = frozenset({"pricing"})

# ----- pricing (server field names; §3.5) -----
# The 1h part of cache writes; missing = billed at the cache-write price.
PRICE_CACHE_CREATION_1H = "price_per_million_cache_creation_1h_input_tokens"
PER_TOKEN_PRICE_FIELDS: tuple[str, ...] = (
    "price_per_million_input_tokens",
    "price_per_million_output_tokens",
    "price_per_million_thoughts_tokens",
    "price_per_million_cache_creation_input_tokens",
    PRICE_CACHE_CREATION_1H,
    "price_per_million_cache_read_input_tokens",
    "price_per_million_image_input_tokens",
    "price_per_million_text_output_tokens",
)
_PRICING_MODE_FIELDS: dict[str, frozenset[str]] = {
    "per_token": frozenset(PER_TOKEN_PRICE_FIELDS) | {"context_gradient", TIME_BANDS_KEY},
    "per_image": frozenset(
        {"price_per_image", "fallback_price_per_image", "dimension_multipliers", "pricing_table"}
    ),
    "per_second": frozenset({"price_per_second", "dimension_multipliers", "pricing_table"}),
    "per_request": frozenset({"price_per_request", "dimension_multipliers", "pricing_table"}),
}
_PRICING_COMMON_FIELDS = frozenset({"pricing_mode", "currency", "note"})
_PRICING_FORBIDDEN_FIELDS = frozenset(
    {
        "tokens_multiplier",
        "tokens_price_adjustment_percent",
        "monthly_tiers",
        "plan_code",
        "plan_name",
        "company_uuid",
        "effective_from",
        "effective_to",
        "status",
        "domain",
        "extra_config",
        "pricing_uuid",
        "billing_strategy",
    }
)
_MODALITY_PRICING_MODES: dict[str, frozenset[str]] = {
    MODALITY_LLM: frozenset({"per_token", "per_request"}),
    MODALITY_IMAGE: frozenset({"per_image", "per_token", "per_request"}),
    MODALITY_VIDEO: frozenset({"per_second", "per_token", "per_request"}),
    MODALITY_VOICE: frozenset({"per_second", "per_request"}),
}
_PRICE_MAX_DECIMALS = 10
_PER_MILLION_WARN_THRESHOLD = Decimal("10000")
_PRICING_TABLE_ROW_KEYS = frozenset({"field", "unit", "price", "conditions"})
_GRADIENT_BAND_KEYS = frozenset({"band_id", "display_name", "max_context_tokens"}) | frozenset(
    PER_TOKEN_PRICE_FIELDS
)
_TIME_BAND_KEYS = TIME_BAND_FIELDS | frozenset(PER_TOKEN_PRICE_FIELDS)
# Unquoted 22:00 is a YAML 1.1 sexagesimal number, hence the hint.
_HHMM_MESSAGE = 'required; a quoted "HH:MM" string from "00:00" to "23:59"'
_BAND_ID_MAX = 64
# A tiered model's off-peak price cannot name one value per tier.
_TIERED_OFF_PEAK_MESSAGE = (
    "分档模型的谷时价无法对应每一档，只能用折扣 "
    "(a tiered model's off-peak price can only be a multiplier)"
)


@dataclass(slots=True)
class ConfigParseResult:
    config: LiteConfig | None
    errors: list[ConfigIssue] = field(default_factory=list)
    warnings: list[ConfigIssue] = field(default_factory=list)

    @property
    def valid(self) -> bool:
        return self.config is not None and not self.errors


def llm_runtime_types() -> frozenset[str]:
    """Provider ``type`` values served by this build: active runtimes of the distribution."""
    return frozenset(spec.runtime for spec in active_specs())


def effective_provider_type(provider_type: str | None) -> str | None:
    """The type an entry written as ``provider_type`` is read as.

    A retired type this build no longer serves reads as its replacement
    (``legacy_provider_types.yaml``); every other value is returned as is.
    Edits compare types with this so a file written with the old type and a
    client sending the type it was shown agree.
    """
    if provider_type is None or provider_type in llm_runtime_types():
        return provider_type
    # Imported here: the preset loader validates its own types with this module.
    from stabledge_mh.lite.legacy_types import legacy_target

    target = legacy_target(provider_type)
    return target.type if target is not None else provider_type


def default_base_urls() -> dict[str, str]:
    """``type -> default_base_url`` for active runtimes that document one."""
    return {spec.runtime: spec.default_base_url for spec in active_specs() if spec.default_base_url}


def default_auth_style(provider_type: str | None) -> str:
    """The runtime row's header style when it is one Me can express, else ``bearer``.

    Anthropic-protocol rows declare ``x_api_key``; an omitted ``auth_style``
    must keep that rather than silently switching to a Bearer header. Voice
    types use the first style of their catalogue row.
    """
    declared = declared_auth_styles(provider_type)
    if declared is not None:
        return declared[0]
    for spec in active_specs():
        if spec.runtime == provider_type and spec.auth_style in AUTH_STYLES:
            return spec.auth_style
    return AUTH_STYLE_BEARER


def declared_auth_styles(provider_type: str | None) -> tuple[str, ...] | None:
    """Header styles a voice / media row allows (first = default); ``None`` for LLM types."""
    voice = voice_type_spec(provider_type)
    if voice is not None:
        return voice.auth_styles
    media = media_type_spec(provider_type)
    return media.auth_styles if media is not None else None


def parse_config_text(text: str) -> ConfigParseResult:
    """Parse and validate a whole document. Empty text means an empty config."""
    lines: dict[str, int] = {}
    try:
        node = yaml.compose(text, Loader=yaml.SafeLoader)
    except yaml.YAMLError as exc:
        mark = getattr(exc, "problem_mark", None)
        line = mark.line + 1 if mark is not None else None
        return ConfigParseResult(
            config=None,
            errors=[ConfigIssue(path="", line=line, message=f"YAML syntax: {exc}", rule="syntax")],
        )
    if node is None:
        return ConfigParseResult(config=LiteConfig())
    try:
        data = yaml.safe_load(text)
    except yaml.YAMLError as exc:  # pragma: no cover - compose already succeeded
        return ConfigParseResult(
            config=None,
            errors=[ConfigIssue(path="", line=None, message=str(exc), rule="syntax")],
        )
    _collect_lines(node, "", lines)
    return _Validator(lines).validate(data)


def _collect_lines(node: yaml.Node, path: str, lines: dict[str, int]) -> None:
    lines.setdefault(path, node.start_mark.line + 1)
    if isinstance(node, yaml.MappingNode):
        for key_node, value_node in node.value:
            key = str(key_node.value)
            child = f"{path}/{_escape_pointer(key)}"
            lines[child] = key_node.start_mark.line + 1
            _collect_lines(value_node, child, lines)
    elif isinstance(node, yaml.SequenceNode):
        for index, item in enumerate(node.value):
            _collect_lines(item, f"{path}/{index}", lines)


def _escape_pointer(token: str) -> str:
    return token.replace("~", "~0").replace("/", "~1")


class _Validator:
    def __init__(self, lines: dict[str, int]) -> None:
        self._lines = lines
        self._errors: list[ConfigIssue] = []
        self._warnings: list[ConfigIssue] = []
        self._llm_types = llm_runtime_types()
        self._voice_types = voice_types()
        self._media_types = media_types()
        self._default_base_urls = default_base_urls()
        self._provider_index: dict[str, int] = {}

    # ----- issue helpers -----
    def _error(self, path: str, message: str, rule: str) -> None:
        self._errors.append(ConfigIssue(path, self._line(path), message, rule))

    def _warn(self, path: str, message: str, rule: str) -> None:
        self._warnings.append(
            ConfigIssue(path, self._line(path), message, rule, severity=ISSUE_SEVERITY_WARNING)
        )

    def _line(self, path: str) -> int | None:
        probe = path
        while True:
            if probe in self._lines:
                return self._lines[probe]
            if not probe:
                return None
            probe = probe.rsplit("/", 1)[0]

    def _unknown_keys(self, mapping: dict[str, Any], allowed: frozenset[str], path: str) -> None:
        for key in mapping:
            if str(key).lower() in _SECRET_FIELD_NAMES:
                self._error(
                    f"{path}/{key}",
                    "plaintext secrets are not allowed in config.yaml; use key_ref",
                    "plaintext_secret",
                )
            elif key not in allowed:
                self._error(f"{path}/{key}", f"unknown field '{key}'", "unknown")

    def _mapping(self, value: Any, path: str) -> dict[str, Any] | None:
        if value is None:
            return {}
        if not isinstance(value, dict):
            self._error(path, "must be a mapping", "type")
            return None
        return value

    def _list(self, value: Any, path: str) -> list[Any]:
        if value is None:
            return []
        if not isinstance(value, list):
            self._error(path, "must be a list", "type")
            return []
        return value

    def _str(
        self, mapping: dict[str, Any], key: str, path: str, *, required: bool, max_len: int = 500
    ) -> str | None:
        value = mapping.get(key)
        if value is None:
            if required:
                self._error(f"{path}/{key}", f"'{key}' is required", "required")
            return None
        if not isinstance(value, str) or not value.strip():
            self._error(f"{path}/{key}", _not_a_string(value), "type")
            return None
        if len(value) > max_len:
            self._error(f"{path}/{key}", f"must be at most {max_len} characters", "maxLength")
            return None
        return value

    def _bool(self, mapping: dict[str, Any], key: str, path: str, default: bool) -> bool:
        value = mapping.get(key, default)
        if not isinstance(value, bool):
            self._error(f"{path}/{key}", "must be true or false", "type")
            return default
        return value

    def _int(
        self,
        mapping: dict[str, Any],
        key: str,
        path: str,
        *,
        minimum: int,
        maximum: int,
        default: int | None,
    ) -> int | None:
        value = mapping.get(key, default)
        if value is None:
            return None
        if isinstance(value, bool) or not isinstance(value, int):
            self._error(f"{path}/{key}", "must be an integer", "type")
            return default
        if not (minimum <= value <= maximum):
            self._error(f"{path}/{key}", f"must be between {minimum} and {maximum}", "minimum")
            return default
        return value

    # ----- document -----
    def validate(self, data: Any) -> ConfigParseResult:
        root = self._mapping(data, "")
        if root is None:
            return ConfigParseResult(config=None, errors=self._errors)
        self._unknown_keys(root, _TOP_KEYS, "")
        version = root.get("schema_version", CONFIG_SCHEMA_VERSION)
        if version != CONFIG_SCHEMA_VERSION:
            self._error(
                "/schema_version",
                f"unsupported schema_version (expected {CONFIG_SCHEMA_VERSION})",
                "enum",
            )
        server = self._server(root.get("server"))
        providers = self._providers(root.get("providers"))
        models = self._models(root.get("models"), providers)
        if self._errors:
            return ConfigParseResult(config=None, errors=self._errors, warnings=self._warnings)
        return ConfigParseResult(
            config=LiteConfig(
                schema_version=CONFIG_SCHEMA_VERSION,
                server=server,
                providers=tuple(providers.values()),
                models=tuple(models),
            ),
            warnings=self._warnings,
        )

    def _server(self, value: Any) -> LiteServerSettings:
        path = "/server"
        mapping = self._mapping(value, path)
        defaults = LiteServerSettings()
        if not mapping:
            return defaults
        self._unknown_keys(mapping, _SERVER_KEYS, path)
        currency = mapping.get("display_currency", defaults.display_currency)
        if not isinstance(currency, str) or not _CURRENCY_RE.match(currency):
            self._error(f"{path}/display_currency", "must be an ISO 4217 code", "pattern")
            currency = defaults.display_currency
        return LiteServerSettings(
            task_retention_days=self._int(
                mapping,
                "task_retention_days",
                path,
                minimum=1,
                maximum=3650,
                default=defaults.task_retention_days,
            )
            or defaults.task_retention_days,
            usage_log=self._bool(mapping, "usage_log", path, defaults.usage_log),
            usage_retention_days=self._int(
                mapping,
                "usage_retention_days",
                path,
                minimum=1,
                maximum=36500,
                default=defaults.usage_retention_days,
            )
            or defaults.usage_retention_days,
            display_currency=currency,
            max_request_body_mib=self._int(
                mapping,
                "max_request_body_mib",
                path,
                minimum=1,
                maximum=1024,
                default=defaults.max_request_body_mib,
            )
            or defaults.max_request_body_mib,
        )

    # ----- providers -----
    def _providers(self, value: Any) -> dict[str, LiteProviderEntry]:
        result: dict[str, LiteProviderEntry] = {}
        for index, raw in enumerate(self._list(value, "/providers")):
            path = f"/providers/{index}"
            mapping = self._mapping(raw, path)
            if mapping is None:
                continue
            self._unknown_keys(mapping, _PROVIDER_KEYS, path)
            provider_id = self._str(mapping, "id", path, required=True, max_len=64)
            if provider_id is not None and not _PROVIDER_ID_RE.match(provider_id):
                self._error(
                    f"{path}/id", "use lowercase letters, digits, '.', '_' or '-'", "pattern"
                )
                provider_id = None
            if provider_id is not None and provider_id in result:
                self._error(f"{path}/id", f"duplicate provider id '{provider_id}'", "conflict")
                provider_id = None
            provider_type = self._str(mapping, "type", path, required=True, max_len=100)
            name = self._str(mapping, "name", path, required=False, max_len=_NAME_MAX)
            enabled = self._bool(mapping, "enabled", path, True)
            config = self._mapping(mapping.get("config"), f"{path}/config") or {}
            legacy = self._legacy_target(provider_type, f"{path}/type")
            legacy_type: str | None = None
            if legacy is not None:
                legacy_type, provider_type = provider_type, legacy.type
                config = legacy.fill(config)
            base_url, auth_style, timeout = self._provider_config(
                config, f"{path}/config", provider_type
            )
            keys = self._keys(mapping.get("keys"), f"{path}/keys")
            if auth_style == AUTH_STYLE_NONE and keys:
                self._error(f"{path}/keys", "auth_style 'none' must not have keys", "conflict")
            preset, connection = self._preset_ref(mapping, path)
            if legacy is not None and preset is None:
                preset, connection = legacy.preset, legacy.connection
            if provider_id is None or provider_type is None:
                continue
            self._provider_index[provider_id] = index
            result[provider_id] = LiteProviderEntry(
                id=provider_id,
                type=provider_type,
                name=name or provider_id,
                enabled=enabled,
                base_url=base_url,
                auth_style=auth_style,
                timeout_seconds=timeout,
                keys=tuple(keys),
                config=dict(config),
                preset=preset,
                connection=connection,
                legacy_type=legacy_type,
            )
        return result

    def _legacy_target(self, provider_type: str | None, path: str) -> LegacyTarget | None:
        """The replacement of a retired provider type, or ``None``.

        Only types listed in ``legacy_provider_types.yaml`` that this build no
        longer serves are replaced; the entry keeps working unchanged in the
        file, a warning (rule ``legacy_type``) says what it is read as.
        """
        if provider_type is None or provider_type in self._llm_types:
            return None
        # Imported here: the preset loader validates its own types with this module.
        from stabledge_mh.lite.legacy_types import legacy_target

        target = legacy_target(provider_type)
        if target is None:
            return None
        self._warn(
            path,
            f"type '{provider_type}' is read as '{target.type}' (preset '{target.preset}')",
            LEGACY_TYPE_RULE,
        )
        return target

    def _preset_ref(self, mapping: dict[str, Any], path: str) -> tuple[str | None, str | None]:
        """``preset`` / ``connection`` (model page v0.2 §3.5): malformed is an error,
        unknown only warns (the entry keeps working with a generic logo and the
        type's default model-list format).
        """
        values: dict[str, str | None] = {}
        for name in ("preset", "connection"):
            value = mapping.get(name)
            malformed = not isinstance(value, str) or not _PRESET_REF_RE.match(value)
            if value is not None and malformed:
                self._error(f"{path}/{name}", "use lowercase letters, digits or '-'", "pattern")
                value = None
            values[name] = value
        preset_id, connection_id = values["preset"], values["connection"]
        if connection_id is not None and preset_id is None:
            self._warn(
                f"{path}/connection", "'connection' without 'preset' is ignored", "reference"
            )
        if preset_id is None:
            return None, None
        # Imported here: the preset loader validates its own types with this module.
        from stabledge_mh.lite.provider_presets import preset_catalog

        preset = preset_catalog().preset(preset_id)
        if preset is None:
            self._warn(f"{path}/preset", f"unknown preset '{preset_id}'", "reference")
        elif connection_id is not None and preset.connection(connection_id) is None:
            self._warn(
                f"{path}/connection",
                f"preset '{preset_id}' has no connection '{connection_id}'",
                "reference",
            )
        return preset_id, connection_id

    def _provider_config(
        self, config: dict[str, Any], path: str, provider_type: str | None
    ) -> tuple[str | None, str, int | None]:
        media = media_type_spec(provider_type)
        allowed_keys = _PROVIDER_CONFIG_KEYS
        if media is None:
            allowed_keys = allowed_keys | _LLM_PROVIDER_CONFIG_KEYS
            self._thinking_controls(config, path)
            self._prompt_cache(config, path, provider_type)
        else:
            # Extra fields only where the type declares them; SDK-addressed types have no URL.
            allowed_keys = allowed_keys | media.field_keys()
            if not media.base_url_editable:
                allowed_keys = allowed_keys - {"base_url"}
        self._unknown_keys(config, allowed_keys, path)
        for key, value in config.items():
            if key != "base_url" and isinstance(value, str) and _SECRET_VALUE_RE.match(value):
                self._error(f"{path}/{key}", "value looks like a plaintext key", "plaintext_secret")
        fallback_auth = default_auth_style(provider_type)
        auth_style = config.get("auth_style", fallback_auth)
        known_styles = AUTH_STYLES | MEDIA_AUTH_STYLES
        if auth_style not in known_styles:
            self._error(f"{path}/auth_style", f"must be one of {sorted(known_styles)}", "enum")
            auth_style = fallback_auth
        declared = declared_auth_styles(provider_type)
        if declared is not None and auth_style not in declared:
            self._error(
                f"{path}/auth_style",
                f"provider type '{provider_type}' supports {list(declared)}",
                "enum",
            )
            auth_style = fallback_auth
        elif declared is None and auth_style in MEDIA_AUTH_STYLES:
            self._error(
                f"{path}/auth_style",
                f"'{auth_style}' is only for image / video provider types",
                "enum",
            )
            auth_style = fallback_auth
        base_url = self._str(config, "base_url", path, required=False, max_len=500)
        if base_url is not None:
            parsed = urlparse(base_url)
            if parsed.scheme not in {"http", "https"} or not parsed.hostname:
                self._error(f"{path}/base_url", "must be an http(s) URL", "format")
                base_url = None
            elif parsed.username or parsed.password or parsed.query:
                self._error(
                    f"{path}/base_url", "must not carry credentials or a query string", "format"
                )
                base_url = None
            elif (
                media is not None
                and media.base_url_root_only
                and (parsed.path not in {"", "/"} or parsed.params or parsed.fragment)
            ):
                self._error(
                    f"{path}/base_url",
                    "must be the resource root (scheme://host[:port]) without a path,"
                    " query or fragment",
                    "format",
                )
                base_url = None
            elif auth_style == AUTH_STYLE_NONE and not is_local_host(parsed.hostname):
                self._error(
                    f"{path}/base_url",
                    "auth_style 'none' is only allowed for loopback or private addresses",
                    "format",
                )
        # Official types fall back to the runtime row's documented endpoint (§11 Q3);
        # protocol types (no default) must name their server.
        has_default = (provider_type is not None and provider_type in self._default_base_urls) or (
            media is not None and not media.base_url_required
        )
        if base_url is None and "base_url" not in config and not has_default:
            self._error(f"{path}/base_url", "'base_url' is required", "required")
        elif base_url is None and "base_url" not in config and auth_style == AUTH_STYLE_NONE:
            self._error(
                f"{path}/base_url",
                "auth_style 'none' needs a loopback or private 'base_url'",
                "required",
            )
        timeout = self._int(config, "timeout_seconds", path, minimum=5, maximum=900, default=None)
        if media is not None:
            for issue in validate_media_provider_fields(config, media):
                self._error(f"{path}{issue.path}", issue.message, issue.rule)
        return base_url, str(auth_style), timeout

    def _thinking_controls(self, config: dict[str, Any], path: str) -> None:
        """``thinking_switch`` / ``effort_wire``: a malformed value is an error (null = none)."""
        if config.get("thinking_switch") is not None:
            parse_thinking_switch(config["thinking_switch"], f"{path}/thinking_switch", self._error)
        if config.get("effort_wire") is not None:
            parse_effort_wire(config["effort_wire"], f"{path}/effort_wire", self._error)
        if config.get("wire_rules") is not None:
            parse_wire_rules(config["wire_rules"], f"{path}/wire_rules", self._error)

    def _prompt_cache(self, config: dict[str, Any], path: str, provider_type: str | None) -> None:
        """``prompt_cache``: the platform pool's shape, breakpoint-cache types only."""
        try:
            declaration = parse_prompt_cache_declaration(config)
            spec = next((s for s in active_specs() if s.runtime == provider_type), None)
            if declaration is not None and spec is not None:
                validate_prompt_cache_declaration_for_mode(
                    declaration, cache_capability_for_value(spec.provider.value).cache_mode
                )
        except PromptCacheDeclarationError as exc:
            self._error(f"{path}/{PROMPT_CACHE_CONFIG_KEY}", str(exc), "format")

    def _keys(self, value: Any, path: str) -> list[LiteKeyEntry]:
        entries: list[LiteKeyEntry] = []
        seen: set[str] = set()
        items = self._list(value, path)
        if len(items) > _KEYS_PER_PROVIDER_MAX:
            self._error(path, f"at most {_KEYS_PER_PROVIDER_MAX} keys per provider", "maxItems")
        for index, raw in enumerate(items):
            item_path = f"{path}/{index}"
            mapping = self._mapping(raw, item_path)
            if mapping is None:
                continue
            self._unknown_keys(mapping, _KEY_ENTRY_KEYS, item_path)
            key_ref = self._str(mapping, "key_ref", item_path, required=True, max_len=220)
            if key_ref is not None and not KEY_REF_RE.match(key_ref):
                if _SECRET_VALUE_RE.match(key_ref):
                    self._error(
                        f"{item_path}/key_ref",
                        "this looks like a plaintext key; store it in the keychain and use key_ref",
                        "plaintext_secret",
                    )
                else:
                    self._error(
                        f"{item_path}/key_ref", "must look like 'keychain:<name>'", "pattern"
                    )
                key_ref = None
            if key_ref is not None and key_ref in seen:
                self._error(f"{item_path}/key_ref", "duplicate key_ref", "conflict")
                key_ref = None
            priority = self._int(
                mapping, "priority", item_path, minimum=0, maximum=1000, default=100
            )
            enabled = self._bool(mapping, "enabled", item_path, True)
            if key_ref is None:
                continue
            seen.add(key_ref)
            entries.append(LiteKeyEntry(key_ref=key_ref, priority=priority or 0, enabled=enabled))
        return entries

    # ----- models -----
    def _models(self, value: Any, providers: dict[str, LiteProviderEntry]) -> list[LiteModelEntry]:
        result: list[LiteModelEntry] = []
        seen: set[str] = set()
        llm_provider_ids: set[str] = set()
        voice_provider_ids: set[str] = set()
        media_provider_ids: dict[str, set[str]] = {MODALITY_IMAGE: set(), MODALITY_VIDEO: set()}
        for index, raw in enumerate(self._list(value, "/models")):
            path = f"/models/{index}"
            mapping = self._mapping(raw, path)
            if mapping is None:
                continue
            self._unknown_keys(mapping, _MODEL_KEYS, path)
            model_id = self._str(mapping, "model_id", path, required=True, max_len=100)
            if model_id is not None and not _MODEL_ID_RE.match(model_id):
                self._error(
                    f"{path}/model_id", "allowed characters: A-Z a-z 0-9 . _ : -", "pattern"
                )
                model_id = None
            if model_id is not None and model_id in seen:
                self._error(f"{path}/model_id", f"duplicate model_id '{model_id}'", "conflict")
                model_id = None
            modality = mapping.get("modality", MODALITY_LLM)
            if modality not in MODALITIES:
                self._error(f"{path}/modality", f"must be one of {sorted(MODALITIES)}", "enum")
                modality = None
            provider_id = self._str(mapping, "provider", path, required=True, max_len=64)
            provider = providers.get(provider_id) if provider_id else None
            if provider_id is not None and provider is None:
                self._error(f"{path}/provider", f"unknown provider '{provider_id}'", "reference")
            display_name = self._str(
                mapping, "display_name", path, required=False, max_len=_NAME_MAX
            )
            description = self._str(
                mapping, "description", path, required=False, max_len=DESCRIPTION_MAX
            )
            enabled = self._bool(mapping, "enabled", path, True)
            config = self._mapping(mapping.get("config"), f"{path}/config") or {}
            if modality == MODALITY_LLM:
                self._llm_config(config, f"{path}/config")
                if provider is not None:
                    llm_provider_ids.add(provider.id)
            elif modality == MODALITY_VOICE:
                self._voice_config(config, f"{path}/config", provider)
                if provider is not None:
                    voice_provider_ids.add(provider.id)
            elif modality in media_provider_ids:
                self._media_config(config, f"{path}/config", provider, modality)
                if provider is not None:
                    media_provider_ids[modality].add(provider.id)
            else:
                # Non-LLM model options are validated by their runtime (stage 2);
                # plaintext secrets are refused everywhere already.
                self._scan_secrets(config, f"{path}/config")
            pricing = (
                self._pricing(mapping.get("pricing"), f"{path}/pricing", modality)
                if mapping.get("pricing") is not None and modality is not None
                else None
            )
            if modality == MODALITY_LLM and provider is not None and pricing is not None:
                self._prompt_cache_price(provider, pricing, f"{path}/pricing")
            if model_id is None or modality is None or provider_id is None:
                continue
            seen.add(model_id)
            result.append(
                LiteModelEntry(
                    model_id=model_id,
                    modality=modality,
                    provider=provider_id,
                    enabled=enabled,
                    display_name=display_name,
                    description=description,
                    config=dict(config),
                    pricing=pricing,
                )
            )
        self._check_provider_types(
            providers, llm_provider_ids, voice_provider_ids, media_provider_ids
        )
        return result

    def _prompt_cache_price(
        self, provider: LiteProviderEntry, pricing: LiteModelPricing, path: str
    ) -> None:
        """Warn when 1h writes are allowed but would be billed at the cache-write price."""
        if pricing.pricing_mode != "per_token" or PRICE_CACHE_CREATION_1H in pricing.prices:
            return
        try:
            declaration = parse_prompt_cache_declaration(provider.config)
        except PromptCacheDeclarationError:
            return  # already an error on the provider entry
        if declaration is not None and PROMPT_CACHE_TTL_1H in declaration.ttls:
            self._warn(
                f"{path}/{PRICE_CACHE_CREATION_1H}",
                f"provider '{provider.id}' allows 1h cache writes; without this price they"
                " are billed at the cache-write price",
                "suspicious",
            )

    def _check_provider_types(
        self,
        providers: dict[str, LiteProviderEntry],
        llm_provider_ids: set[str],
        voice_provider_ids: set[str],
        media_provider_ids: dict[str, set[str]],
    ) -> None:
        """Each model needs a provider type of its modality; unused unknown types warn."""
        for provider in providers.values():
            path = f"/providers/{self._provider_index[provider.id]}/type"
            is_llm = provider.type in self._llm_types
            is_voice = provider.type in self._voice_types
            if provider.id in llm_provider_ids and not is_llm:
                self._error(
                    path, f"provider type '{provider.type}' is not an available LLM runtime", "enum"
                )
            if provider.id in voice_provider_ids and not is_voice:
                self._error(
                    path,
                    f"provider type '{provider.type}' is not a speech recognition type "
                    f"(one of {sorted(self._voice_types)})",
                    "enum",
                )
            media = media_type_spec(provider.type)
            for modality, ids in media_provider_ids.items():
                if provider.id in ids and (media is None or media.modality != modality):
                    self._error(
                        path,
                        f"provider type '{provider.type}' is not a {modality} type "
                        f"(one of {sorted(media_types(modality))})",
                        "enum",
                    )
            used = llm_provider_ids | voice_provider_ids
            used = used.union(*media_provider_ids.values())
            if not (is_llm or is_voice or media is not None or provider.id in used):
                self._warn(
                    path,
                    f"provider type '{provider.type}' is not served by this core yet",
                    "unsupported",
                )

    def _llm_config(self, config: dict[str, Any], path: str) -> None:
        self._unknown_keys(config, _LLM_CONFIG_KEYS, path)
        if config.get("wire_rules") is not None:
            parse_wire_rules(config["wire_rules"], f"{path}/wire_rules", self._error)
        self._str(config, "provider_model_name", path, required=True, max_len=200)
        for key in _LLM_BOOL_KEYS:
            if key in config and not (config[key] is None and key in _LLM_NULLABLE_KEYS):
                self._bool(config, key, path, False)
        for key, (minimum, maximum) in _LLM_INT_RANGES.items():
            if key in config:
                self._int(config, key, path, minimum=minimum, maximum=maximum, default=None)
        temperature = config.get("temperature")
        if temperature is not None and (
            isinstance(temperature, bool)
            or not isinstance(temperature, (int, float))
            or not 0 <= temperature <= 2
        ):
            self._error(f"{path}/temperature", "must be a number between 0 and 2", "maximum")
        self._enum(config, "reasoning_surface", path, _REASONING_SURFACES)
        self._enum(config, "thinking_display", path, _THINKING_DISPLAYS)
        self._enum(config, "sampling_policy", path, frozenset(p.value for p in SamplingPolicy))
        self._enum(config, "tool_schema_policy", path, frozenset(p.value for p in ToolSchemaPolicy))
        if "thinking_efforts" in config:
            try:
                validate_thinking_efforts_payload(config.get("thinking_efforts"))
            except ThinkingEffortsValidationError as exc:
                self._error(f"{path}/thinking_efforts", str(exc), "type")
        self._input_modalities(config.get("input_modalities"), f"{path}/input_modalities")
        self._user_overrides(config.get(ENTRY_USER_OVERRIDES), f"{path}/{ENTRY_USER_OVERRIDES}")
        self._field_sources(config.get(ENTRY_FIELD_SOURCES), f"{path}/{ENTRY_FIELD_SOURCES}")
        self._upstream_pricing(
            config.get(ENTRY_UPSTREAM_PRICING), f"{path}/{ENTRY_UPSTREAM_PRICING}"
        )
        self._override_conflicts(config, path)

    def _upstream_pricing(self, value: Any, path: str) -> None:
        """``{currency, input, output, cache_read?, fetched_at}``, or absent / null.

        Prices per million tokens as decimal strings, like discovery's
        ``upstream_pricing.normalized``; ``fetched_at`` an ISO 8601 time with
        a zone. Only the shape is checked: nothing reads it at run time.
        """
        if value is None:
            return
        if not isinstance(value, dict):
            shape = "{currency, input, output, cache_read?, fetched_at}"
            self._error(path, f"must be an object {shape}", "type")
            return
        self._unknown_keys(value, _UPSTREAM_PRICING_KEYS, path)
        currency = value.get("currency")
        if not isinstance(currency, str) or not _CURRENCY_RE.match(currency):
            message = "must be a 3-letter upper-case currency code"
            self._error(f"{path}/currency", message, "pattern")
        for key in ("input", "output", "cache_read"):
            price = value.get(key)
            if price is None:
                if key != "cache_read":
                    self._error(f"{path}/{key}", f"'{key}' is required", "required")
                continue
            if not isinstance(price, str):
                message = "must be a decimal number written as a string"
                self._error(f"{path}/{key}", message, "type")
                continue
            self._amount(price, f"{path}/{key}")
        fetched_at = value.get("fetched_at")
        if not isinstance(fetched_at, str) or not _zoned_iso_time(fetched_at):
            self._error(
                f"{path}/fetched_at",
                "must be an ISO 8601 time with a zone, such as 2026-12-15T07:00:00Z",
                "format",
            )

    def _input_modalities(self, value: Any, path: str) -> None:
        if value is None:
            return
        if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
            self._error(path, "must be a list of strings or null", "type")
            return
        unknown = sorted(set(value) - INPUT_MODALITIES)
        if unknown:
            self._error(path, f"unknown {unknown}; use {sorted(INPUT_MODALITIES)}", "enum")
        elif len(set(value)) != len(value):
            self._error(path, "must not repeat a modality", "uniqueItems")

    def _user_overrides(self, value: Any, path: str) -> None:
        """Field names the user set by hand; unknown names only warn (newer Me versions)."""
        if value is None:
            return
        if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
            self._error(path, "must be a list of field names", "type")
            return
        for index, name in enumerate(value):
            if name not in MODEL_ENTRY_FIELDS and name not in _USER_OVERRIDE_EXTRA_NAMES:
                self._warn(f"{path}/{index}", f"unknown capability field '{name}'", "unknown")

    def _field_sources(self, value: Any, path: str) -> None:
        """Where each capability value came from: ``{field: source}``.

        Kept for the client's labels; the runtime never reads it. Keys are
        model-entry field names (discovery's ``capabilities.x`` names count as
        their alias); an unknown name only warns (newer Me versions), a source
        outside :data:`SOURCES` or the same field twice is an error.
        """
        if value is None:
            return
        if not isinstance(value, dict):
            self._error(path, "must be an object of field name -> source", "type")
            return
        seen: dict[str, str] = {}
        for name, source in value.items():
            pointer = f"{path}/{name}"
            if not isinstance(source, str) or source not in SOURCES:
                self._error(pointer, f"must be one of {', '.join(sorted(SOURCES))}", "enum")
            target = canonical_field(str(name))
            if target not in CAPABILITY_FIELDS:
                self._warn(pointer, f"unknown capability field '{name}'", "unknown")
            elif target in seen:
                self._error(pointer, f"same field as '{seen[target]}'", "unique")
            else:
                seen[target] = str(name)

    def _override_conflicts(self, config: dict[str, Any], path: str) -> None:
        """Two hand-set fields that contradict each other (fields r3 §0.1) are an error.

        Only fields named in ``user_overrides`` count: a conflict with a value
        from a lower layer is resolved by discovery (the user wins) instead.
        """
        names = config.get("user_overrides")
        if not isinstance(names, list):
            return
        hand = {name: config.get(name) for name in names if isinstance(name, str)}
        forced = hand.get("thinking_forced") is True
        if forced and hand.get("supports_thinking_disabled") is True:
            self._error(
                f"{path}/supports_thinking_disabled",
                "must be false while thinking_forced is true",
                "conflict",
            )
        if hand.get("has_thinking") is False and (forced or bool(hand.get("thinking_efforts"))):
            self._error(
                f"{path}/has_thinking",
                "false requires thinking_forced false and an empty thinking_efforts",
                "conflict",
            )

    def _voice_config(
        self, config: dict[str, Any], path: str, provider: LiteProviderEntry | None
    ) -> None:
        """Voice ``config`` (server ASR YAML fields); the provider type's routes bound ``capabilities``."""
        self._unknown_keys(config, VOICE_CONFIG_KEYS, path)
        self._scan_secrets(config, path)
        spec = voice_type_spec(provider.type) if provider is not None else None
        for issue in validate_voice_config(config, spec, check_unknown=False):
            if issue.path.rsplit("/", 1)[-1].lower() in _SECRET_FIELD_NAMES:
                continue  # reported as a plaintext secret already
            self._error(f"{path}{issue.path}", issue.message, issue.rule)
        params = config.get("default_params")
        if isinstance(params, dict):
            for key, item in params.items():
                if isinstance(item, str) and _SECRET_VALUE_RE.match(item):
                    self._error(
                        f"{path}/default_params/{key}",
                        "value looks like a plaintext key",
                        "plaintext_secret",
                    )

    def _media_config(
        self,
        config: dict[str, Any],
        path: str,
        provider: LiteProviderEntry | None,
        modality: str,
    ) -> None:
        """Image / video ``config``: a catalogue row of the provider's type plus a few knobs."""
        self._unknown_keys(config, MEDIA_CONFIG_KEYS, path)
        self._scan_secrets(config, path)
        spec = media_type_spec(provider.type) if provider is not None else None
        if spec is not None and spec.modality != modality:
            spec = None  # the provider type check reports the mismatch
        for issue in validate_media_model_config(config, spec):
            if issue.rule == "unknown":
                continue  # reported by _unknown_keys (with the plaintext-secret rule)
            self._error(f"{path}{issue.path}", issue.message, issue.rule)

    def _scan_secrets(self, value: Any, path: str) -> None:
        if isinstance(value, dict):
            for key, item in value.items():
                child = f"{path}/{key}"
                if str(key).lower() in _SECRET_FIELD_NAMES:
                    self._error(
                        child,
                        "plaintext secrets are not allowed in config.yaml; use key_ref",
                        "plaintext_secret",
                    )
                else:
                    self._scan_secrets(item, child)
        elif isinstance(value, list):
            for index, item in enumerate(value):
                self._scan_secrets(item, f"{path}/{index}")

    def _enum(self, config: dict[str, Any], key: str, path: str, allowed: frozenset[str]) -> None:
        value = config.get(key)
        if value is not None and value not in allowed:
            message = f"must be one of {sorted(allowed)}"
            if isinstance(value, bool):
                message = f"{message}; {_YAML_BOOL_HINT}"
            self._error(f"{path}/{key}", message, "enum")

    # ----- pricing -----
    def _pricing(self, value: Any, path: str, modality: str) -> LiteModelPricing | None:
        mapping = self._mapping(value, path)
        if mapping is None:
            return None
        mode = mapping.get("pricing_mode")
        if mode not in _PRICING_MODE_FIELDS:
            self._error(
                f"{path}/pricing_mode", f"must be one of {sorted(_PRICING_MODE_FIELDS)}", "enum"
            )
            return None
        if mode not in _MODALITY_PRICING_MODES[modality]:
            self._error(
                f"{path}/pricing_mode",
                f"'{mode}' does not fit modality '{modality}'",
                "enum",
            )
            return None
        allowed = _PRICING_MODE_FIELDS[mode] | _PRICING_COMMON_FIELDS
        for key in mapping:
            if key in _PRICING_FORBIDDEN_FIELDS:
                self._error(f"{path}/{key}", f"'{key}' is not used by the local core", "forbidden")
            elif key not in allowed:
                self._error(f"{path}/{key}", f"unknown field '{key}' for {mode}", "unknown")
        currency = mapping.get("currency")
        if not isinstance(currency, str) or not _CURRENCY_RE.match(currency):
            self._error(f"{path}/currency", "required; ISO 4217 code such as CNY", "pattern")
            currency = None
        note = self._str(mapping, "note", path, required=False, max_len=_NOTE_MAX)
        prices: dict[str, Decimal] = {}
        for key in sorted(allowed):
            if key.startswith("price_per_") or key.startswith("fallback_price_"):
                if mapping.get(key) is None:
                    continue
                amount = self._amount(mapping[key], f"{path}/{key}")
                if amount is None:
                    continue
                prices[key] = amount
                if key.startswith("price_per_million_") and amount > _PER_MILLION_WARN_THRESHOLD:
                    self._warn(f"{path}/{key}", "unusually high price per million", "suspicious")
        multipliers = self._multipliers(mapping.get("dimension_multipliers"), path)
        table = self._pricing_table(mapping.get("pricing_table"), f"{path}/pricing_table")
        gradient = self._gradient(mapping.get("context_gradient"), f"{path}/context_gradient")
        time_bands = self._time_bands(
            mapping.get(TIME_BANDS_KEY),
            f"{path}/{TIME_BANDS_KEY}",
            tiered=bool(gradient and gradient.get("bands")),
        )
        if currency is None:
            return None
        return LiteModelPricing(
            pricing_mode=str(mode),
            currency=currency,
            prices=prices,
            dimension_multipliers=multipliers,
            pricing_table=tuple(table),
            context_gradient=gradient,
            time_bands=time_bands,
            note=note,
        )

    def _amount(self, value: Any, path: str) -> Decimal | None:
        if isinstance(value, bool) or not isinstance(value, (str, int, float)):
            self._error(path, "must be a decimal number written as a string", "type")
            return None
        try:
            amount = Decimal(str(value).strip())
        except InvalidOperation:
            self._error(path, "must be a decimal number", "type")
            return None
        if not amount.is_finite() or amount < 0:
            self._error(path, "must be a non-negative decimal", "minimum")
            return None
        exponent = amount.as_tuple().exponent
        if isinstance(exponent, int) and -exponent > _PRICE_MAX_DECIMALS:
            self._error(path, f"at most {_PRICE_MAX_DECIMALS} decimal places", "pattern")
            return None
        return amount

    def _multipliers(self, value: Any, path: str) -> dict[str, Any]:
        mapping = self._mapping(value, f"{path}/dimension_multipliers")
        if not mapping:
            return {}
        for dimension, table in mapping.items():
            table_path = f"{path}/dimension_multipliers/{dimension}"
            entries = self._mapping(table, table_path)
            for option, factor in (entries or {}).items():
                self._amount(factor, f"{table_path}/{option}")
        return dict(mapping)

    def _pricing_table(self, value: Any, path: str) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        for index, raw in enumerate(self._list(value, path)):
            row_path = f"{path}/{index}"
            row = self._mapping(raw, row_path)
            if row is None:
                continue
            self._unknown_keys(row, _PRICING_TABLE_ROW_KEYS, row_path)
            self._str(row, "field", row_path, required=True, max_len=100)
            self._str(row, "unit", row_path, required=False, max_len=50)
            if row.get("price") is None:
                self._error(f"{row_path}/price", "'price' is required", "required")
            else:
                self._amount(row["price"], f"{row_path}/price")
            if row.get("conditions") is not None and not isinstance(row["conditions"], dict):
                self._error(f"{row_path}/conditions", "must be a mapping", "type")
            rows.append(dict(row))
        return rows

    def _gradient(self, value: Any, path: str) -> dict[str, Any] | None:
        if value is None:
            return None
        mapping = self._mapping(value, path)
        if mapping is None:
            return None
        self._unknown_keys(mapping, frozenset({"bands"}), path)
        previous = 0
        bands = self._list(mapping.get("bands"), f"{path}/bands")
        seen_ids: set[str] = set()
        for index, raw in enumerate(bands):
            band_path = f"{path}/bands/{index}"
            band = self._mapping(raw, band_path)
            if band is None:
                continue
            self._unknown_keys(band, _GRADIENT_BAND_KEYS, band_path)
            self._band_id(band, band_path, seen_ids)
            self._str(band, "display_name", band_path, required=False, max_len=_NAME_MAX)
            for key in PER_TOKEN_PRICE_FIELDS:
                if band.get(key) is not None:
                    self._amount(band[key], f"{band_path}/{key}")
            # Only the last band may be open-ended (null: "and above").
            if band.get("max_context_tokens") is None and index == len(bands) - 1:
                continue
            limit = self._int(
                band, "max_context_tokens", band_path, minimum=1, maximum=100_000_000, default=None
            )
            if limit is None:
                self._error(
                    f"{band_path}/max_context_tokens",
                    "required; only the last band may be null (no upper limit)",
                    "required",
                )
            elif limit <= previous:
                self._error(
                    f"{band_path}/max_context_tokens", "must increase band by band", "minimum"
                )
            else:
                previous = limit
        return dict(mapping)

    def _band_id(self, band: dict[str, Any], path: str, seen: set[str]) -> None:
        band_id = self._str(band, "band_id", path, required=True, max_len=_BAND_ID_MAX)
        if band_id is None:
            return
        if band_id in seen:
            self._error(f"{path}/band_id", f"duplicate band_id '{band_id}'", "conflict")
        seen.add(band_id)

    def _time_bands(self, value: Any, path: str, *, tiered: bool) -> dict[str, Any] | None:
        """Off-peak bands (:mod:`app.lite.pricing_time_bands`).

        Each band sets exactly one of ``multiplier`` or absolute prices; a tiered
        model (``context_gradient`` with bands) may only use ``multiplier``. No
        moment may fall into two bands, so a bill never depends on band order.
        """
        if value is None:
            return None
        mapping = self._mapping(value, path)
        if mapping is None:
            return None
        self._unknown_keys(mapping, TIME_BANDS_FIELDS, path)
        if not valid_zone(mapping.get("timezone")):
            self._error(
                f"{path}/timezone", "required; an IANA time zone such as Asia/Shanghai", "pattern"
            )
        seen_ids: set[str] = set()
        covered: list[tuple[str, list[tuple[int, int]], int]] = []
        for index, raw in enumerate(self._list(mapping.get("bands"), f"{path}/bands")):
            band_path = f"{path}/bands/{index}"
            band = self._mapping(raw, band_path)
            if band is None:
                continue
            self._unknown_keys(band, _TIME_BAND_KEYS, band_path)
            self._band_id(band, band_path, seen_ids)
            self._str(band, "display_name", band_path, required=False, max_len=_NAME_MAX)
            self._time_band_price(band, band_path, tiered=tiered)
            windows = self._list(band.get("windows"), f"{band_path}/windows")
            if not windows:
                self._error(f"{band_path}/windows", "at least one window", "required")
            for window_index, raw_window in enumerate(windows):
                window_path = f"{band_path}/windows/{window_index}"
                window = self._time_window(raw_window, window_path)
                if window is None:
                    continue
                spans = window.week_spans()
                clash = next(
                    (
                        other_path
                        for other_path, other_spans, other_band in covered
                        if other_band != index and spans_overlap(spans, other_spans)
                    ),
                    None,
                )
                if clash is not None:
                    message = f"overlaps {clash}: a moment would fall into two bands"
                    self._error(window_path, message, "conflict")
                covered.append((window_path, spans, index))
        return dict(mapping)

    def _time_band_price(self, band: dict[str, Any], path: str, *, tiered: bool) -> None:
        prices = [key for key in PER_TOKEN_PRICE_FIELDS if band.get(key) is not None]
        multiplier = band.get(TIME_BAND_MULTIPLIER_KEY)
        if multiplier is not None and prices:
            self._error(path, "set either multiplier or prices, not both", "conflict")
        elif multiplier is None and not prices:
            self._error(path, "set multiplier or at least one price", "required")
        if multiplier is not None:
            factor_path = f"{path}/{TIME_BAND_MULTIPLIER_KEY}"
            factor = self._amount(multiplier, factor_path)
            if factor is not None and not (0 < factor <= TIME_BAND_MULTIPLIER_MAX):
                self._error(
                    factor_path,
                    f"must be greater than 0 and at most {TIME_BAND_MULTIPLIER_MAX}",
                    "maximum" if factor > 0 else "minimum",
                )
        for key in prices:
            if tiered:
                self._error(f"{path}/{key}", _TIERED_OFF_PEAK_MESSAGE, "conflict")
            else:
                self._amount(band[key], f"{path}/{key}")

    def _time_window(self, raw: Any, path: str) -> TimeWindow | None:
        window = self._mapping(raw, path)
        if window is None:
            return None
        self._unknown_keys(window, TIME_WINDOW_FIELDS, path)
        bounds: dict[str, int | None] = {}
        for key in ("start", "end"):
            bounds[key] = parse_hhmm(window.get(key))
            if bounds[key] is None:
                self._error(f"{path}/{key}", _HHMM_MESSAGE, "pattern")
        weekdays = self._weekdays(window.get("weekdays"), f"{path}/weekdays")
        start, end = bounds["start"], bounds["end"]
        if start is None or end is None or weekdays is None:
            return None
        if start == end:
            self._error(
                f"{path}/end",
                "must differ from start (an end before the start crosses midnight)",
                "conflict",
            )
            return None
        return TimeWindow(start=start, end=end, weekdays=weekdays)

    def _weekdays(self, value: Any, path: str) -> frozenset[int] | None:
        if value is None:
            return ALL_WEEKDAYS
        if not isinstance(value, list) or not value:
            self._error(path, "a non-empty list of ISO weekdays, 1 (Monday) .. 7 (Sunday)", "type")
            return None
        days: set[int] = set()
        for index, day in enumerate(value):
            if isinstance(day, bool) or not isinstance(day, int) or day not in ALL_WEEKDAYS:
                self._error(f"{path}/{index}", "must be 1 (Monday) .. 7 (Sunday)", "enum")
                return None
            if day in days:
                self._error(f"{path}/{index}", "duplicate weekday", "unique")
                return None
            days.add(day)
        return frozenset(days)


# Read-only views for the form schemas (provider-types / pricing-schema) so the
# forms and the validator cannot drift apart.
LLM_BOOL_KEYS = _LLM_BOOL_KEYS
LLM_INT_RANGES = _LLM_INT_RANGES
REASONING_SURFACES = _REASONING_SURFACES
THINKING_DISPLAYS = _THINKING_DISPLAYS
PRICING_MODE_FIELDS = _PRICING_MODE_FIELDS
MODALITY_PRICING_MODES = _MODALITY_PRICING_MODES
PRICE_MAX_DECIMALS = _PRICE_MAX_DECIMALS
NAME_MAX = _NAME_MAX
NOTE_MAX = _NOTE_MAX


def is_local_host(hostname: str) -> bool:
    """``localhost``, loopback or private literal address (no DNS lookup)."""
    if hostname.lower() == "localhost":
        return True
    try:
        address = ipaddress.ip_address(hostname.strip("[]"))
    except ValueError:
        return False
    return address.is_loopback or address.is_private


__all__ = [
    "DESCRIPTION_MAX",
    "ENTRY_UPSTREAM_PRICING",
    "KEY_REF_RE",
    "LLM_BOOL_KEYS",
    "LLM_INT_RANGES",
    "MODALITY_PRICING_MODES",
    "NAME_MAX",
    "NOTE_MAX",
    "PER_TOKEN_PRICE_FIELDS",
    "PRICE_MAX_DECIMALS",
    "PRICING_MODE_FIELDS",
    "REASONING_SURFACES",
    "THINKING_DISPLAYS",
    "ConfigParseResult",
    "default_auth_style",
    "declared_auth_styles",
    "default_base_urls",
    "is_local_host",
    "llm_runtime_types",
    "parse_config_text",
]
