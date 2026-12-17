"""Fetch a provider's model list: ``POST /v1/config/model-discovery`` (model page v0.2 §3).

Two kinds of request:

* **draft** (the provider is not saved yet): ``preset_id`` / ``connection_id``,
  optionally overriding ``base_url``, ``auth_style`` and ``key_ref``;
* **saved** (``provider_id``): the entry's own address, auth style and first
  usable key; the list format comes from its ``preset`` / ``connection``, or
  from the type's protocol when the entry has none.

Parsing follows the list *format* only (``openai_models``, ``anthropic_models``,
``ollama_tags`` plus the ``ollama_show`` detail, and ``json_list`` located by
the preset's ``items_path`` / ``id_path`` / ``label_path``) and the preset's data
(``model_list.detail`` object form, P-005: dotted paths onto the generic
capability fields of :mod:`app.lite.capability_fields`); no vendor is named here.

Key rules are the core's usual ones: the secret is never in the request,
a key goes only to an origin the user approved for it (``ORIGIN_NOT_TRUSTED``
otherwise, nothing sent), keyless requests only to loopback / private hosts.
In component mode the host checks the origin instead and refuses the request;
that refusal is reported as ``ORIGIN_NOT_TRUSTED`` too (with ``detail.origin``
and ``detail.key_ref``), never as a connection failure.
Redirects are followed only within the same origin, the body is capped at
4 MiB and the whole call at 10 seconds. An upstream failure is an answer
(``ok: false``, HTTP 200), never an error of this route.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable, Coroutine
from dataclasses import dataclass, field
from time import perf_counter
from typing import Any
from urllib.parse import urlencode, urljoin, urlparse

import httpx

from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.lite.capability_fields import (
    CAPABILITY_CHAT,
    CAPABILITY_FIELDS,
    CAPABILITY_PREFIX,
    ENTRY_FIELD_SOURCES,
    ENTRY_SUPPORTS_CHAT,
    ENTRY_USER_OVERRIDES,
    FIELD_CHAT,
    FIELD_CONTEXT_WINDOW,
    FIELD_INPUT_MODALITIES,
    FIELD_SUPPORTS_THINKING_DISABLED,
    FIELD_THINKING,
    FIELD_THINKING_EFFORTS,
    FIELD_THINKING_FORCED,
    FIELD_VISION,
    MODALITY_IMAGE,
    MODEL_ENTRY_FIELDS,
    OP_LEVELS,
    SCOPE_INSTANCE,
    SOURCE_LOCAL_TABLE,
    SOURCE_PRESET_HINT,
    SOURCE_UPSTREAM,
    SOURCE_USER,
    TARGET_EFFORT_DEFAULT,
    DetailRequest,
    DetailSpec,
    EffortWire,
    FieldRule,
    canonical_field,
    efforts_from_levels,
    extract,
    normalize_value,
    render_detail_body,
    render_detail_url,
    resolve,
    split_path,
)
from stabledge_mh.lite.capability_table import CapabilityTable, capability_table
from stabledge_mh.lite.config_loader import KEY_REF_RE, is_local_host
from stabledge_mh.lite.config_model import (
    AUTH_STYLE_BEARER,
    AUTH_STYLE_NONE,
    AUTH_STYLE_X_API_KEY,
    AUTH_STYLES,
    LiteConfig,
    LiteModelEntry,
    LiteProviderEntry,
)
from stabledge_mh.lite.config_resources import invalid, not_found
from stabledge_mh.lite.config_schemas import PROTOCOL_ANTHROPIC_MESSAGES, protocol_of
from stabledge_mh.lite.config_test import (
    CATEGORY_AUTH_FAILED,
    CATEGORY_CALL_FAILED,
    CATEGORY_CONNECT_TIMEOUT,
    CATEGORY_CONNECTION_FAILED,
    CATEGORY_NO_ENABLED_KEY,
    CATEGORY_ORIGIN_NOT_TRUSTED,
    CATEGORY_QUOTA_EXHAUSTED,
    CATEGORY_RATE_LIMITED,
    CATEGORY_READ_TIMEOUT,
    message_for,
)
from stabledge_mh.lite.constants import (
    LOCALE_ZH_CN,
    MODEL_DISCOVERY_DETAIL_CONCURRENCY,
    MODEL_DISCOVERY_DETAIL_MAX,
    MODEL_DISCOVERY_DETAIL_TIMEOUT_SECONDS,
    MODEL_DISCOVERY_MAX_BYTES,
    MODEL_DISCOVERY_MAX_MODELS,
    MODEL_DISCOVERY_MAX_PAGES,
    MODEL_DISCOVERY_MAX_REDIRECTS,
    MODEL_DISCOVERY_PAGE_LIMIT,
    MODEL_DISCOVERY_TIMEOUT_SECONDS,
    MODEL_LIST_BAD_RESPONSE,
    MODEL_LIST_NOT_SUPPORTED,
    MODEL_LIST_UNKNOWN_PRESET,
)
from stabledge_mh.lite.credentials import CredentialBroker
from stabledge_mh.lite.errors import LiteHttpError
from stabledge_mh.lite.origins import TrustStore, origin_of_url
from stabledge_mh.lite.provider_presets import (
    CAPABILITY_KEYS,
    DETAIL_OLLAMA_SHOW,
    FORMAT_ANTHROPIC_MODELS,
    FORMAT_JSON_LIST,
    FORMAT_OLLAMA_TAGS,
    FORMAT_OPENAI_MODELS,
    KIND_CHAT,
    KIND_EMBEDDING,
    PLACEHOLDER_BASE_URL,
    PLACEHOLDER_ORIGIN,
    ModelListSpec,
    PresetCatalog,
    ProviderPreset,
    connection_effort_levels,
    preset_catalog,
    provider_controls,
)
from stabledge_mh.lite.registry import effective_base_url, runtime_spec_for_type
from stabledge_mh.lite.upstream_denial import denial_of
from stabledge_mh.lite.upstream_pricing import UpstreamPricing, upstream_pricing_of
from stabledge_mh.providers.llm.endpoint_paths import strip_endpoint_suffix

logger = get_logger("model_hub.lite.model_discovery")

HINT_SOURCE_PRESET = "preset"
# Protocol-level conventions of the list formats (not vendor knowledge).
ANTHROPIC_VERSION = "2023-06-01"
_ANTHROPIC_ROOT_SUFFIXES: tuple[str, ...] = ("/v1/messages", "/v1")
# Shape of the one log line that lists a list item's field paths (no values).
_FIELD_PATHS_DEPTH = 2
_FIELD_PATHS_MAX = 80
_FIELD_NAME_MAX = 64
_OLLAMA_CONTEXT_SUFFIX = ".context_length"
_OLLAMA_SHOW_PATH = "/api/show"
_OLLAMA_CAP_COMPLETION = "completion"
_OLLAMA_CAP_EMBEDDING = "embedding"
# Effort levels of an ``/api/show`` answer, in the generic rule form (the
# ``ollama_show`` alias has no ``fields`` of its own in the preset).
_OLLAMA_SHOW_LEVELS: tuple[FieldRule, ...] = (
    FieldRule(
        target=FIELD_THINKING_EFFORTS, paths=(("thinking", "values"),), op=OP_LEVELS, operand=True
    ),
    FieldRule(target=TARGET_EFFORT_DEFAULT, paths=(("thinking", "default"),)),
)
_DEFAULT_PORTS: dict[str, int] = {"http": 80, "https": 443}
_REDIRECT_STATUSES: frozenset[int] = frozenset({301, 302, 303, 307, 308})
_STATUS_CATEGORY: dict[int, str] = {
    401: CATEGORY_AUTH_FAILED,
    403: CATEGORY_AUTH_FAILED,
    402: CATEGORY_QUOTA_EXHAUSTED,
    404: MODEL_LIST_NOT_SUPPORTED,
    405: MODEL_LIST_NOT_SUPPORTED,
    429: CATEGORY_RATE_LIMITED,
}
_MESSAGES: dict[str, tuple[str, str]] = {
    MODEL_LIST_NOT_SUPPORTED: (
        "这个服务不提供模型列表，请手动输入模型名",
        "This service does not offer a model list; enter model names by hand",
    ),
    MODEL_LIST_BAD_RESPONSE: (
        "模型列表的格式不认识，请手动输入模型名",
        "The model list came back in an unknown format; enter model names by hand",
    ),
}

ClientFactory = Callable[[bool], httpx.AsyncClient]


def _default_client(local: bool) -> httpx.AsyncClient:
    # Loopback / private servers are reached directly, never through a proxy
    # configured for the internet.
    return httpx.AsyncClient(
        follow_redirects=False,
        timeout=httpx.Timeout(MODEL_DISCOVERY_TIMEOUT_SECONDS),
        trust_env=not local,
    )


def discovery_message(code: str, locale: str) -> str:
    texts = _MESSAGES.get(code)
    if texts is None:
        return message_for(code, locale)
    return texts[0] if locale == LOCALE_ZH_CN else texts[1]


# ----- what to fetch -----


@dataclass(frozen=True, slots=True)
class DiscoveryTarget:
    """Where and how one list request goes.

    :ivar key_refs: candidate keys in order; the first whose secret is present
        and whose origin is approved is sent. Empty: no key is sent.
    :ivar provider: the saved entry (``configured_as``); ``None`` for drafts.
    :ivar keyless_local: a draft without a key may still list a loopback /
        private server (the key is optional there); a saved entry that needs
        a key and has none answers ``NO_ENABLED_KEY``.
    """

    base_url: str
    auth_style: str
    key_refs: tuple[str, ...]
    model_list: ModelListSpec | None
    preset: ProviderPreset | None = None
    provider: LiteProviderEntry | None = None
    keyless_local: bool = False
    effort_wire: EffortWire | None = None
    # Provider type the local capability table matches on (``""``: none).
    provider_type: str = ""
    # Connection-level effort levels a thinking model without a menu inherits.
    effort_levels: tuple[str, ...] = ()


def _unknown_preset(pointer: str, message: str) -> LiteHttpError:
    return LiteHttpError(
        422,
        MODEL_LIST_UNKNOWN_PRESET,
        message,
        {"errors": [{"path": pointer, "message": message, "rule": "reference"}]},
    )


def _host_of(url: str) -> str:
    return (urlparse(url).hostname or "").lower()


def _check_base_url(url: str, pointer: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme not in _DEFAULT_PORTS or not parsed.hostname:
        raise invalid(pointer, "must be an http(s) URL", "format")
    if parsed.username or parsed.password or parsed.query:
        raise invalid(pointer, "must not carry credentials or a query string", "format")


def default_model_list(provider_type: str) -> ModelListSpec | None:
    """List format of an entry without a known preset: by its type's protocol."""
    spec = runtime_spec_for_type(provider_type)
    if spec is None:
        return None
    if protocol_of(spec) == PROTOCOL_ANTHROPIC_MESSAGES:
        return ModelListSpec(
            format=FORMAT_ANTHROPIC_MODELS, url=f"{PLACEHOLDER_BASE_URL}/v1/models"
        )
    return ModelListSpec(format=FORMAT_OPENAI_MODELS, url=f"{PLACEHOLDER_BASE_URL}/models")


def draft_target(
    catalog: PresetCatalog,
    *,
    preset_id: str,
    connection_id: str | None,
    base_url: str | None,
    auth_style: str | None,
    key_ref: str | None,
) -> DiscoveryTarget:
    """Target of a provider that is not saved yet.

    :raises LiteHttpError: 422 ``MODEL_LIST_UNKNOWN_PRESET`` for an unknown preset /
        connection, 422 ``MODEL_CONFIG_INVALID`` for a bad override.
    """
    preset = catalog.preset(preset_id)
    if preset is None:
        raise _unknown_preset("/preset_id", f"unknown preset '{preset_id}'")
    connection = preset.connection(connection_id)
    if connection is None:
        raise _unknown_preset(
            "/connection_id", f"preset '{preset_id}' has no connection '{connection_id}'"
        )
    url = (base_url or "").strip() or connection.resolved_base_url()
    if not url:
        raise invalid("/base_url", "this preset needs a service address", "required")
    _check_base_url(url, "/base_url")
    # Without an explicit style, a key given to a keyless connection (a local
    # server or custom service the user protected) switches to the keyed default.
    style = auth_style or connection.auth_style_for(has_key=key_ref is not None)
    if style not in AUTH_STYLES:
        raise invalid("/auth_style", f"must be one of {sorted(AUTH_STYLES)}", "enum")
    local = is_local_host(_host_of(url))
    if style == AUTH_STYLE_NONE and not local:
        raise invalid(
            "/base_url",
            "auth_style 'none' is only allowed for loopback or private addresses",
            "format",
        )
    if key_ref is not None:
        if style == AUTH_STYLE_NONE:
            raise invalid("/key_ref", "auth_style 'none' must not have a key", "conflict")
        if not KEY_REF_RE.match(key_ref):
            raise invalid("/key_ref", "must look like 'keychain:<name>'", "pattern")
    return DiscoveryTarget(
        base_url=url,
        auth_style=style,
        key_refs=(key_ref,) if key_ref is not None else (),
        model_list=connection.model_list,
        preset=preset,
        keyless_local=True,
        effort_wire=connection.effort_wire,
        provider_type=connection.type,
        effort_levels=connection.effort_levels,
    )


def saved_target(catalog: PresetCatalog, config: LiteConfig, provider_id: str) -> DiscoveryTarget:
    """Target of a saved provider entry (``Refresh model list``).

    The preset's connection is used only when it still matches the entry's
    type; otherwise (or without a preset) the type's protocol decides.

    :raises LiteHttpError: 404 when the provider does not exist.
    """
    provider = config.provider(provider_id)
    if provider is None:
        raise not_found("provider", provider_id)
    preset = catalog.preset(provider.preset)
    connection = preset.connection(provider.connection) if preset is not None else None
    if connection is not None and connection.type == provider.type:
        model_list = connection.model_list
    else:
        model_list = default_model_list(provider.type)
    _, effort_wire = provider_controls(catalog, provider)
    enabled = sorted(
        (key.priority, index, key.key_ref) for index, key in enumerate(provider.keys) if key.enabled
    )
    return DiscoveryTarget(
        base_url=effective_base_url(provider) or "",
        auth_style=provider.auth_style,
        key_refs=tuple(ref for _, _, ref in enabled) if provider.needs_key else (),
        model_list=model_list,
        preset=preset,
        provider=provider,
        effort_wire=effort_wire,
        provider_type=provider.type,
        effort_levels=connection_effort_levels(catalog, provider),
    )


# ----- result -----


@dataclass(frozen=True, slots=True)
class Adjustment:
    """One field changed by a constraint (fields r3 §0.1).

    ``field`` took ``value`` because of the field ``because``; ``source`` is the
    layer that gave ``because`` its value (``user`` / ``upstream`` / ...).
    """

    field: str
    value: Any
    because: str
    source: str

    def to_dict(self) -> dict[str, Any]:
        value = list(self.value) if isinstance(self.value, list) else self.value
        return {
            "field": self.field,
            "value": value,
            "because": self.because,
            "source": self.source,
        }


@dataclass(slots=True)
class DiscoveredModel:
    """One listed model; capability fields are ``None`` while nobody knows them.

    Layers fill fields through :meth:`offer` in priority order (user >
    upstream > local table > preset hint), so an earlier layer is never
    overwritten; ``sources`` remembers which layer gave each field.
    """

    id: str
    label: str
    kind: str = KIND_CHAT
    context_window: int | None = None
    capabilities: dict[str, bool | None] = field(default_factory=dict)
    size_bytes: int | None = None
    family: str | None = None
    owned_by: str | None = None
    configured_as: str | None = None
    hint_source: str | None = None
    max_output_tokens: int | None = None
    input_modalities: list[str] | None = None
    supports_thinking_disabled: bool | None = None
    thinking_forced: bool | None = None
    default_thinking: bool | None = None
    thinking_efforts: list[dict[str, Any]] | None = None
    sources: dict[str, str] = field(default_factory=dict)
    # Field conflicts resolved by :func:`apply_constraints` (one line each).
    warnings: list[str] = field(default_factory=list)
    # The same conflicts in structured form, one per changed field, so clients
    # render their own text instead of parsing ``warnings``.
    adjustments: list[Adjustment] = field(default_factory=list)
    # Price the list item carries itself (``model_list.price_keys``);
    # ``None`` when the preset declares none or the item has none.
    upstream_pricing: UpstreamPricing | None = None
    # The list item as the upstream sent it: read by ``detail`` paths, never serialised.
    raw: Any = field(default=None, repr=False)

    def value_of(self, name: str) -> Any:
        """Current value of a capability field (``capabilities.x`` or a top-level field)."""
        if name.startswith(CAPABILITY_PREFIX):
            return self.capabilities.get(name[len(CAPABILITY_PREFIX) :])
        return getattr(self, name) if name in CAPABILITY_FIELDS else None

    def offer(self, name: str, value: Any, source: str) -> bool:
        """Fill an empty field (earlier layers win); ``True`` when it was filled."""
        if (
            value is None
            or name not in CAPABILITY_FIELDS
            or self.value_of(name) is not None
            or self.sources.get(name) == SOURCE_USER
        ):
            return False
        if name.startswith(CAPABILITY_PREFIX):
            self.capabilities[name[len(CAPABILITY_PREFIX) :]] = value
        else:
            setattr(self, name, value)
        self.sources[name] = source
        return True

    def force(self, name: str, value: Any, source: str) -> None:
        """Set a field regardless of earlier layers (the user's own value)."""
        if name not in CAPABILITY_FIELDS:
            return
        if name.startswith(CAPABILITY_PREFIX):
            self.capabilities[name[len(CAPABILITY_PREFIX) :]] = value
        else:
            setattr(self, name, value)
        self.sources[name] = source

    def to_dict(self) -> dict[str, Any]:
        item: dict[str, Any] = {
            "id": self.id,
            "label": self.label,
            "kind": self.kind,
            "context_window": self.context_window,
            "capabilities": {name: self.capabilities.get(name) for name in CAPABILITY_KEYS},
        }
        chat = self.capabilities.get(CAPABILITY_CHAT)
        if chat is not None:  # only when a layer knows it (P-034)
            item["capabilities"][CAPABILITY_CHAT] = chat
        if self.size_bytes is not None:
            item["size_bytes"] = self.size_bytes
        if self.family is not None:
            item["family"] = self.family
        if self.owned_by is not None:
            item["owned_by"] = self.owned_by
        item["configured_as"] = self.configured_as
        item["hint_source"] = self.hint_source
        item["max_output_tokens"] = self.max_output_tokens
        item["input_modalities"] = (
            None if self.input_modalities is None else list(self.input_modalities)
        )
        item["supports_thinking_disabled"] = self.supports_thinking_disabled
        item["thinking_forced"] = self.thinking_forced
        item["default_thinking"] = self.default_thinking
        item["thinking_efforts"] = (
            None
            if self.thinking_efforts is None
            else [dict(option) for option in self.thinking_efforts]
        )
        item["sources"] = dict(self.sources)
        item["warnings"] = list(self.warnings)
        item["adjustments"] = [adjustment.to_dict() for adjustment in self.adjustments]
        item["upstream_pricing"] = (
            None if self.upstream_pricing is None else self.upstream_pricing.to_dict()
        )
        return item


def apply_user(model: DiscoveredModel, entry: LiteModelEntry | None) -> None:
    """Fields the user set by hand on the saved model (``user_overrides``) win over all.

    An overridden field keeps the user's value even when it is ``null`` or
    absent (the user said "not known"; a merge patch deletes null keys); lower
    layers do not fill it afterwards.
    """
    if entry is None:
        return
    names = entry.config.get("user_overrides")
    if not isinstance(names, list):
        return
    forced: set[str] = set()
    for name in names:
        target = canonical_field(name) if isinstance(name, str) else ""
        if target not in CAPABILITY_FIELDS:
            continue
        model.force(target, normalize_value(target, entry.config.get(name)), SOURCE_USER)
        forced.add(target)
    if FIELD_INPUT_MODALITIES in forced and FIELD_VISION not in forced:
        modalities = model.input_modalities
        vision = None if modalities is None else MODALITY_IMAGE in modalities
        model.force(FIELD_VISION, vision, SOURCE_USER)


# Rank of a value's source for conflict resolution (lower wins); an unknown
# source ranks below every layer.
_SOURCE_RANK: dict[str, int] = {
    SOURCE_USER: 0,
    SOURCE_UPSTREAM: 1,
    SOURCE_LOCAL_TABLE: 2,
    SOURCE_PRESET_HINT: 3,
}


def _rank(model: DiscoveredModel, name: str) -> int:
    return _SOURCE_RANK.get(model.sources.get(name, ""), len(_SOURCE_RANK))


def _settle(
    model: DiscoveredModel,
    keep: str,
    other: str,
    other_value: Any,
    fallback: tuple[str, Any],
) -> None:
    """Resolve one conflict between ``keep`` (the conservative field) and ``other``.

    The field from the higher-ranked source holds its value; on a tie the
    conservative ``keep`` holds. The loser takes ``other_value`` (when
    ``keep`` holds) or ``fallback`` = ``(field, value)`` is applied to ``keep``.
    """
    if _rank(model, keep) <= _rank(model, other):
        name, value, because = other, other_value, keep
    else:
        (name, value), because = fallback, other
    source = model.sources.get(because, SOURCE_PRESET_HINT)
    model.force(name, value, source)
    model.warnings.append(f"{name} set to {value!r} because of {because}")
    model.adjustments.append(Adjustment(field=name, value=value, because=because, source=source))


def apply_constraints(model: DiscoveredModel) -> None:
    """Field constraints (fields r3 §0.1), checked once all layers are in.

    * ``thinking_forced=true`` -> ``supports_thinking_disabled=false``;
    * ``has_thinking=false`` -> ``thinking_efforts=[]`` and ``thinking_forced=false``.

    ``is_multimodal`` set by the user is never re-derived (see
    :func:`apply_user` / :func:`apply_fields`).
    """
    if model.thinking_forced is True and model.supports_thinking_disabled is True:
        _settle(
            model,
            FIELD_THINKING_FORCED,
            FIELD_SUPPORTS_THINKING_DISABLED,
            False,
            (FIELD_THINKING_FORCED, False),
        )
    if model.capabilities.get("thinking") is False:
        if model.thinking_forced is True:
            _settle(model, FIELD_THINKING, FIELD_THINKING_FORCED, False, (FIELD_THINKING, True))
        if model.thinking_efforts and model.capabilities.get("thinking") is False:
            _settle(model, FIELD_THINKING, FIELD_THINKING_EFFORTS, [], (FIELD_THINKING, True))


def apply_fields(model: DiscoveredModel, values: dict[str, Any], source: str) -> None:
    """Offer one layer's values; ``capabilities.vision`` follows ``input_modalities``."""
    for name, value in values.items():
        model.offer(name, value, source)
    if model.input_modalities is not None:
        model.offer(
            FIELD_VISION,
            MODALITY_IMAGE in model.input_modalities,
            model.sources.get(FIELD_INPUT_MODALITIES, source),
        )


class _Failure(Exception):
    def __init__(self, code: str, http_status: int | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.http_status = http_status


def apply_list_defaults(
    models: list[DiscoveredModel], rules: tuple[FieldRule, ...], wire: EffortWire | None
) -> None:
    """``model_list_defaults.fields`` read from every list item (any format).

    Runs after the connection's own ``detail`` fields, so a preset's paths win
    and the defaults only fill what is still empty.
    """
    if not rules:
        return
    for model in models:
        apply_fields(model, extract(model.raw, rules, wire), SOURCE_UPSTREAM)


def field_paths(item: Any) -> list[str]:
    """Key paths of one list item down to two levels, never values (for one log line).

    A list of objects shows as ``key[]`` and is read through its first element.
    """
    paths: list[str] = []

    def walk(value: Any, prefix: str, depth: int) -> None:
        if isinstance(value, list):
            value = value[0] if value else None
        if not isinstance(value, dict) or depth >= _FIELD_PATHS_DEPTH:
            return
        for key in value:
            if len(paths) >= _FIELD_PATHS_MAX:
                return
            name = str(key)[:_FIELD_NAME_MAX]
            inner = value[key]
            path = f"{prefix}.{name}" if prefix else name
            paths.append(f"{path}[]" if isinstance(inner, list) else path)
            walk(inner, f"{path}[]" if isinstance(inner, list) else path, depth + 1)

    walk(item, "", 0)
    return paths


def render_list_url(spec: ModelListSpec, base_url: str) -> str:
    """Fill ``{base_url}`` / ``{origin}``.

    A base URL saved with an endpoint tail (``.../api/v3/responses``, pasted from
    a console before tails were stripped on save) is read without it, by the
    same URL-shape rule the call path joins with. ``anthropic_models`` roots are
    written without ``/v1``; a base that already ends in ``/v1`` or
    ``/v1/messages`` (accepted by the Messages adapter too) is cut back to the
    root first.
    """
    base = strip_endpoint_suffix(base_url)
    if spec.format == FORMAT_ANTHROPIC_MODELS:
        for suffix in _ANTHROPIC_ROOT_SUFFIXES:
            if base.lower().endswith(suffix):
                base = base[: -len(suffix)]
                break
    origin = origin_of_url(base_url) or base
    return spec.url.replace(PLACEHOLDER_BASE_URL, base).replace(PLACEHOLDER_ORIGIN, origin)


def _positive_int(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        return None
    return value


def _text(value: Any) -> str | None:
    return value if isinstance(value, str) and value.strip() else None


def _decode(body: bytes) -> Any:
    try:
        return json.loads(body)
    except ValueError as exc:
        raise _Failure(MODEL_LIST_BAD_RESPONSE) from exc


def parse_openai_models(payload: Any) -> list[DiscoveredModel]:
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, list):
        raise _Failure(MODEL_LIST_BAD_RESPONSE)
    models: list[DiscoveredModel] = []
    for item in data:
        model_id = _text(item.get("id")) if isinstance(item, dict) else None
        if model_id is None:
            raise _Failure(MODEL_LIST_BAD_RESPONSE)
        models.append(
            DiscoveredModel(
                id=model_id,
                label=_text(item.get("display_name")) or model_id,
                owned_by=_text(item.get("owned_by")),
                raw=item,
            )
        )
    return models


def _first(payload: Any, path: str) -> Any:
    segments = split_path(path)
    return next(resolve(payload, segments), None) if segments is not None else None


def parse_json_list(payload: Any, spec: ModelListSpec) -> list[DiscoveredModel]:
    """A list found at ``items_path``; items without a usable id are skipped.

    An item may be a bare string (the id itself). The answer is a bad
    response only when no list is found there at all.
    """
    items = payload if not spec.items_path else _first(payload, spec.items_path)
    if not isinstance(items, list):
        raise _Failure(MODEL_LIST_BAD_RESPONSE)
    models: list[DiscoveredModel] = []
    seen: set[str] = set()
    for item in items:
        if isinstance(item, str):
            model_id, label, raw = _text(item), None, {"id": item}
        elif isinstance(item, dict):
            model_id = _text(_first(item, spec.id_path))
            label = _text(_first(item, spec.label_path)) if spec.label_path else None
            raw = item
        else:
            continue
        if model_id is None or model_id in seen:
            continue
        seen.add(model_id)
        models.append(
            DiscoveredModel(
                id=model_id,
                label=label or model_id,
                owned_by=_text(raw.get("owned_by")),
                raw=raw,
            )
        )
    return models


def parse_anthropic_page(payload: Any) -> tuple[list[DiscoveredModel], str | None]:
    """One page; the second value is the ``after_id`` of the next page (``None``: last)."""
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, list):
        raise _Failure(MODEL_LIST_BAD_RESPONSE)
    models: list[DiscoveredModel] = []
    for item in data:
        model_id = _text(item.get("id")) if isinstance(item, dict) else None
        if model_id is None:
            raise _Failure(MODEL_LIST_BAD_RESPONSE)
        models.append(
            DiscoveredModel(
                id=model_id, label=_text(item.get("display_name")) or model_id, raw=item
            )
        )
    after = _text(payload.get("last_id")) if payload.get("has_more") is True else None
    return models, after


def parse_ollama_tags(payload: Any) -> list[DiscoveredModel]:
    items = payload.get("models") if isinstance(payload, dict) else None
    if not isinstance(items, list):
        raise _Failure(MODEL_LIST_BAD_RESPONSE)
    models: list[DiscoveredModel] = []
    for item in items:
        if not isinstance(item, dict):
            raise _Failure(MODEL_LIST_BAD_RESPONSE)
        name = _text(item.get("name")) or _text(item.get("model"))
        if name is None:
            raise _Failure(MODEL_LIST_BAD_RESPONSE)
        details = item.get("details")
        family = _text(details.get("family")) if isinstance(details, dict) else None
        models.append(
            DiscoveredModel(
                id=name,
                label=name,
                size_bytes=_positive_int(item.get("size")),
                family=family,
                raw=item,
            )
        )
    return models


def apply_ollama_show(model: DiscoveredModel, payload: Any, wire: EffortWire | None = None) -> None:
    """Fill kind / capabilities / context / effort levels from one ``/api/show`` answer.

    Best effort; the levels (``thinking.values``, booleans skipped) get their
    ``wire`` from the connection's ``effort_wire``.
    """
    if not isinstance(payload, dict):
        return
    caps = payload.get("capabilities")
    if isinstance(caps, list):
        names = {item for item in caps if isinstance(item, str)}
        if _OLLAMA_CAP_EMBEDDING in names and _OLLAMA_CAP_COMPLETION not in names:
            model.kind = KIND_EMBEDDING
        else:
            model.kind = KIND_CHAT
        model.capabilities = {name: name in names for name in CAPABILITY_KEYS}
        for name in CAPABILITY_KEYS:
            model.sources[CAPABILITY_PREFIX + name] = SOURCE_UPSTREAM
    info = payload.get("model_info")
    if isinstance(info, dict):
        for key, value in info.items():
            window = _positive_int(value)
            if isinstance(key, str) and key.endswith(_OLLAMA_CONTEXT_SUFFIX) and window:
                model.context_window = window
                model.sources[FIELD_CONTEXT_WINDOW] = SOURCE_UPSTREAM
                break
    apply_fields(model, extract(payload, _OLLAMA_SHOW_LEVELS, wire), SOURCE_UPSTREAM)


def apply_hint(model: DiscoveredModel, preset: ProviderPreset | None) -> None:
    """Fill what the upstream left out from the preset's ``suggested_models`` (same id)."""
    hint = preset.hint(model.id) if preset is not None else None
    if hint is None:
        return
    filled = False
    if model.label == model.id and hint.label:
        model.label = hint.label
        filled = True
    filled |= model.offer(FIELD_CONTEXT_WINDOW, hint.context_window, SOURCE_PRESET_HINT)
    for name, flag in hint.capabilities.items():
        filled |= model.offer(CAPABILITY_PREFIX + name, flag, SOURCE_PRESET_HINT)
    if filled:
        model.hint_source = HINT_SOURCE_PRESET


def apply_connection_efforts(
    model: DiscoveredModel, levels: tuple[str, ...], wire: EffortWire | None
) -> None:
    """A thinking model with no menu yet inherits the connection's effort levels.

    Lowest layer (preset hint); a list the user cleared on purpose stays empty.
    """
    if not levels or model.value_of(FIELD_THINKING) is not True or model.thinking_efforts:
        return
    menu = efforts_from_levels(list(levels), wire)
    model.offer(FIELD_THINKING_EFFORTS, menu, SOURCE_PRESET_HINT)


# Layers whose values a new model entry takes from the core (``fill_new_entry``).
_FILL_SOURCES: frozenset[str] = frozenset({SOURCE_LOCAL_TABLE, SOURCE_PRESET_HINT})


def fill_new_entry(
    config: dict[str, Any],
    provider: LiteProviderEntry,
    *,
    catalog: PresetCatalog | None = None,
    table: CapabilityTable | None = None,
) -> dict[str, str]:
    """Fill a new LLM entry's empty capability fields the way discovery would.

    For ``POST /models`` and ``models:bulk``: a model added by hand, or under a
    provider without a list, never goes through discovery. Layers: the request's
    own values > local table > preset hint; fields named in ``user_overrides``
    stay as the request left them. Discovery's constraints run afterwards, so a
    request value always beats a filled one. Only keys absent (or null) in
    ``config`` are written; each filled field is recorded in ``field_sources``.

    :returns: ``{model-entry field: source}`` of what was filled.
    """
    name = config.get("provider_model_name")
    if not isinstance(name, str) or not name:
        return {}
    catalog = preset_catalog() if catalog is None else catalog
    table = capability_table() if table is None else table
    model = DiscoveredModel(id=name, label=name)
    for entry_name in MODEL_ENTRY_FIELDS:
        target = canonical_field(entry_name)
        value = normalize_value(target, config.get(entry_name))
        if value is not None:
            model.force(target, value, SOURCE_USER)
    overrides = config.get(ENTRY_USER_OVERRIDES)
    if isinstance(overrides, list):
        for item in overrides:
            target = canonical_field(item) if isinstance(item, str) else ""
            if target in CAPABILITY_FIELDS and target not in model.sources:
                model.force(target, None, SOURCE_USER)
    _, wire = provider_controls(catalog, provider)
    apply_fields(model, table.lookup(provider.type, name, wire), SOURCE_LOCAL_TABLE)
    apply_hint(model, catalog.preset(provider.preset))
    apply_connection_efforts(model, connection_effort_levels(catalog, provider), wire)
    apply_constraints(model)
    filled: dict[str, str] = {}
    for entry_name in sorted(MODEL_ENTRY_FIELDS):
        target = canonical_field(entry_name)
        source = model.sources.get(target, "")
        value = model.value_of(target)
        if source not in _FILL_SOURCES or value is None or config.get(entry_name) is not None:
            continue
        config[entry_name] = _copied(value)
        filled[entry_name] = source
    if _named_not_for_chat(config, model, catalog, name):
        config[ENTRY_SUPPORTS_CHAT] = False
        filled[ENTRY_SUPPORTS_CHAT] = SOURCE_PRESET_HINT
    _record_sources(config, filled)
    return filled


def _named_not_for_chat(
    config: dict[str, Any], model: DiscoveredModel, catalog: PresetCatalog, name: str
) -> bool:
    """A new entry whose name the ``kind_rules`` call an embedding / rerank model.

    Such an entry gets ``supports_chat: false`` so a client that does not filter
    by kind still keeps it out of chat. Only the embedding kind
    counts: audio-named models include chat models with audio input. A value
    from the request, the table or ``user_overrides`` is never replaced.
    """
    return (
        config.get(ENTRY_SUPPORTS_CHAT) is None
        and FIELD_CHAT not in model.sources
        and catalog.kind_of(name) == KIND_EMBEDDING
    )


def _copied(value: Any) -> Any:
    if isinstance(value, list):
        return [dict(item) if isinstance(item, dict) else item for item in value]
    return value


def _record_sources(config: dict[str, Any], filled: dict[str, str]) -> None:
    """Merge ``filled`` into ``field_sources``; a malformed map is left to the loader."""
    if not filled:
        return
    current = config.get(ENTRY_FIELD_SOURCES)
    if current is not None and not isinstance(current, dict):
        return
    merged: dict[str, Any] = dict(current or {})
    for entry_name, source in filled.items():
        merged.pop(canonical_field(entry_name), None)  # discovery's name of the same field
        merged[entry_name] = source
    config[ENTRY_FIELD_SOURCES] = merged


def configured_names(config: LiteConfig, provider: LiteProviderEntry | None) -> dict[str, str]:
    """``provider_model_name -> model_id`` of the entry's models (first one wins)."""
    names: dict[str, str] = {}
    if provider is None:
        return names
    for model in config.models:
        if model.provider != provider.id:
            continue
        name = model.config.get("provider_model_name")
        if isinstance(name, str) and name not in names:
            names[name] = model.model_id
    return names


# ----- the call -----


def _with_query(url: str, params: dict[str, str]) -> str:
    return f"{url}{'&' if '?' in url else '?'}{urlencode(params)}"


async def _bounded(calls: list[Coroutine[Any, Any, None]], remaining: float) -> None:
    """Run detail calls until ``remaining`` seconds are used up; the rest are cancelled."""
    tasks = [asyncio.create_task(call) for call in calls]
    _, pending = await asyncio.wait(tasks, timeout=remaining)
    for task in pending:
        task.cancel()
    if pending:
        await asyncio.gather(*pending, return_exceptions=True)


class ModelDiscoverer:
    def __init__(
        self,
        *,
        broker: CredentialBroker,
        trust: TrustStore,
        client_factory: ClientFactory = _default_client,
        timeout_seconds: float = MODEL_DISCOVERY_TIMEOUT_SECONDS,
        detail_timeout_seconds: float = MODEL_DISCOVERY_DETAIL_TIMEOUT_SECONDS,
        table_source: Callable[[], CapabilityTable] = capability_table,
    ) -> None:
        self._broker = broker
        self._trust = trust
        self._client_factory = client_factory
        self._timeout = timeout_seconds
        self._detail_timeout = detail_timeout_seconds
        self._table_source = table_source

    async def run(
        self,
        target: DiscoveryTarget,
        *,
        catalog: PresetCatalog,
        config: LiteConfig,
        locale: str,
        trace_id: str | None = None,
    ) -> dict[str, Any]:
        """One discovery; every outcome is returned as a body, never raised."""
        started = perf_counter()
        spec = target.model_list
        if spec is None or not target.base_url:
            return self._failure(target, None, MODEL_LIST_NOT_SUPPORTED, None, started, locale)
        url = render_list_url(spec, target.base_url)
        source = {"format": spec.format, "url": url}
        headers, refused, blocked_ref = self._auth_headers(target)
        if refused is not None:
            body = self._failure(target, source, refused, None, started, locale)
            if blocked_ref is not None:
                body["error"]["detail"]["key_ref"] = blocked_ref
                body["error"]["detail"]["origin"] = origin_of_url(target.base_url)
            return body
        if spec.format == FORMAT_ANTHROPIC_MODELS:
            headers["anthropic-version"] = ANTHROPIC_VERSION
        deadline = started + self._timeout
        local = is_local_host(_host_of(target.base_url))
        try:
            async with self._client_factory(local) as client:
                models = await asyncio.wait_for(
                    self._fetch_list(client, spec, url, headers), timeout=self._timeout
                )
                truncated = len(models) > MODEL_DISCOVERY_MAX_MODELS
                models = models[:MODEL_DISCOVERY_MAX_MODELS]
                self._log_field_paths(target, spec, url, models)
                for model in models:
                    model.kind = catalog.kind_of(model.id)
                    model.upstream_pricing = upstream_pricing_of(model.raw, spec.price_keys)
                if spec.detail == DETAIL_OLLAMA_SHOW:
                    await self._ollama_details(client, target, models, headers, deadline)
                elif isinstance(spec.detail, DetailSpec):
                    await self._spec_details(client, target, spec.detail, models, headers, deadline)
                apply_list_defaults(models, catalog.list_defaults, target.effort_wire)
        except _Failure as failure:
            return self._failure(
                target, source, failure.code, failure.http_status, started, locale, trace_id
            )
        except httpx.ConnectTimeout:
            return self._failure(
                target, source, CATEGORY_CONNECT_TIMEOUT, None, started, locale, trace_id
            )
        except (TimeoutError, httpx.TimeoutException):
            return self._failure(
                target, source, CATEGORY_READ_TIMEOUT, None, started, locale, trace_id
            )
        except httpx.HTTPError as exc:
            return self._transport_failure(target, source, exc, started, locale, trace_id)
        names = configured_names(config, target.provider)
        table = self._table_source()
        for model in models:
            model.configured_as = names.get(model.id)
            if model.configured_as is not None:
                apply_user(model, config.model(model.configured_as))
            # Layers below the upstream, highest first (fields r1: user > upstream >
            # local table > preset hint); each only fills what is still empty.
            apply_fields(
                model,
                table.lookup(target.provider_type, model.id, target.effort_wire),
                SOURCE_LOCAL_TABLE,
            )
            apply_hint(model, target.preset)
            apply_connection_efforts(model, target.effort_levels, target.effort_wire)
            apply_constraints(model)
        return {
            "ok": True,
            "source": source,
            "elapsed_ms": int((perf_counter() - started) * 1000),
            "truncated": truncated,
            "models": [model.to_dict() for model in models],
        }

    def _transport_failure(
        self,
        target: DiscoveryTarget,
        source: dict[str, str],
        exc: httpx.HTTPError,
        started: float,
        locale: str,
        trace_id: str | None,
    ) -> dict[str, Any]:
        """A transport error; a host refusal for an untrusted origin keeps its own code.

        Component mode: the host, not this process, holds the trust list and
        refuses the request (``denied`` on the exception chain). The UI then
        asks the user to approve ``detail.origin`` for ``detail.key_ref``.
        """
        denial = denial_of(exc)
        if denial is None or denial.code != CATEGORY_ORIGIN_NOT_TRUSTED:
            return self._failure(
                target, source, CATEGORY_CONNECTION_FAILED, None, started, locale, trace_id
            )
        body = self._failure(
            target, source, CATEGORY_ORIGIN_NOT_TRUSTED, None, started, locale, trace_id
        )
        detail = body["error"]["detail"]
        detail["origin"] = denial.origin or origin_of_url(target.base_url)
        key_ref = next((ref for ref in target.key_refs if self._broker.has(ref)), None)
        if key_ref is not None:
            detail["key_ref"] = key_ref
        return body

    def _auth_headers(
        self, target: DiscoveryTarget
    ) -> tuple[dict[str, str], str | None, str | None]:
        """``(headers, refused category, blocked key_ref)``; nothing secret leaves unapproved."""
        if not target.key_refs:
            if target.auth_style == AUTH_STYLE_NONE:
                return {}, None, None
            if target.keyless_local and is_local_host(_host_of(target.base_url)):
                return {}, None, None
            return {}, CATEGORY_NO_ENABLED_KEY, None
        origin = origin_of_url(target.base_url)
        blocked: str | None = None
        for key_ref in target.key_refs:
            if not self._broker.has(key_ref):
                continue
            if origin is None or not self._trust.is_trusted(key_ref, origin):
                blocked = blocked or key_ref
                continue
            secret = self._broker.get(key_ref)
            if secret is None:
                continue
            if target.auth_style == AUTH_STYLE_X_API_KEY:
                return {"x-api-key": secret}, None, None
            if target.auth_style == AUTH_STYLE_BEARER:
                return {"Authorization": f"Bearer {secret}"}, None, None
            return {}, None, None
        if blocked is not None:
            return {}, CATEGORY_ORIGIN_NOT_TRUSTED, blocked
        return {}, CATEGORY_NO_ENABLED_KEY, None

    async def _fetch_list(
        self,
        client: httpx.AsyncClient,
        spec: ModelListSpec,
        url: str,
        headers: dict[str, str],
    ) -> list[DiscoveredModel]:
        if spec.format == FORMAT_ANTHROPIC_MODELS:
            models: list[DiscoveredModel] = []
            params = {"limit": str(MODEL_DISCOVERY_PAGE_LIMIT)}
            for _ in range(MODEL_DISCOVERY_MAX_PAGES):
                payload = await self._get_json(client, _with_query(url, params), headers)
                page, after = parse_anthropic_page(payload)
                models.extend(page)
                if after is None:
                    break
                params = {"limit": str(MODEL_DISCOVERY_PAGE_LIMIT), "after_id": after}
            return models
        payload = await self._get_json(client, url, headers)
        if spec.format == FORMAT_OLLAMA_TAGS:
            return parse_ollama_tags(payload)
        if spec.format == FORMAT_JSON_LIST:
            return parse_json_list(payload, spec)
        return parse_openai_models(payload)

    async def _get_json(self, client: httpx.AsyncClient, url: str, headers: dict[str, str]) -> Any:
        status, body = await self._request(client, "GET", url, headers, None)
        if status >= 400:
            raise _Failure(_STATUS_CATEGORY.get(status, CATEGORY_CALL_FAILED), status)
        return _decode(body)

    async def _request(
        self,
        client: httpx.AsyncClient,
        method: str,
        url: str,
        headers: dict[str, str],
        payload: dict[str, Any] | None,
    ) -> tuple[int, bytes]:
        """Send with same-origin redirects only and a capped body (error bodies are not read)."""
        origin = origin_of_url(url)
        current = url
        for _ in range(MODEL_DISCOVERY_MAX_REDIRECTS + 1):
            async with client.stream(method, current, headers=headers, json=payload) as response:
                status = response.status_code
                if status in _REDIRECT_STATUSES:
                    location = response.headers.get("location")
                    following = urljoin(current, location) if location else None
                    if following is None or origin_of_url(following) != origin:
                        # Never carry the key to another origin.
                        raise _Failure(MODEL_LIST_BAD_RESPONSE, status)
                    current = following
                    continue
                if status >= 400:
                    return status, b""
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body.extend(chunk)
                    if len(body) > MODEL_DISCOVERY_MAX_BYTES:
                        raise _Failure(MODEL_LIST_BAD_RESPONSE, status)
                return status, bytes(body)
        raise _Failure(MODEL_LIST_BAD_RESPONSE)

    async def _ollama_details(
        self,
        client: httpx.AsyncClient,
        target: DiscoveryTarget,
        models: list[DiscoveredModel],
        headers: dict[str, str],
        deadline: float,
    ) -> None:
        """Ask ``/api/show`` for chat models; failures only leave the fields empty."""
        origin = origin_of_url(target.base_url)
        chosen = [model for model in models if model.kind == KIND_CHAT][:MODEL_DISCOVERY_DETAIL_MAX]
        remaining = deadline - perf_counter()
        if origin is None or not chosen or remaining <= 0:
            return
        gate = asyncio.Semaphore(MODEL_DISCOVERY_DETAIL_CONCURRENCY)
        url = f"{origin}{_OLLAMA_SHOW_PATH}"

        async def one(model: DiscoveredModel) -> None:
            async with gate:
                try:
                    status, body = await asyncio.wait_for(
                        self._request(client, "POST", url, headers, {"model": model.id}),
                        timeout=self._detail_timeout,
                    )
                    if status < 400:
                        apply_ollama_show(model, json.loads(body), target.effort_wire)
                except (TimeoutError, ValueError, _Failure, httpx.HTTPError):
                    return

        await _bounded([one(model) for model in chosen], remaining)

    async def _spec_details(
        self,
        client: httpx.AsyncClient,
        target: DiscoveryTarget,
        detail: DetailSpec,
        models: list[DiscoveredModel],
        headers: dict[str, str],
        deadline: float,
    ) -> None:
        """Map detail answers (if any ``request``), then the list items, onto the fields.

        The list item is read for every model: it is the only source without a
        ``request``, and otherwise fills what the detail answer left out (a
        path missing there, a failed call, or a model beyond the detail limits),
        so one ``fields`` mapping may name paths of both.
        """
        if detail.request is not None:
            await self._detail_calls(
                client, target, detail, detail.request, models, headers, deadline
            )
        for model in models:
            values = extract(model.raw, detail.fields, target.effort_wire)
            apply_fields(model, values, SOURCE_UPSTREAM)

    async def _detail_calls(
        self,
        client: httpx.AsyncClient,
        target: DiscoveryTarget,
        detail: DetailSpec,
        request: DetailRequest,
        models: list[DiscoveredModel],
        headers: dict[str, str],
        deadline: float,
    ) -> None:
        """Per-model (or one service-wide) detail calls.

        Detail calls stay on the provider's origin, reuse the list request's
        headers and the ``MODEL_DISCOVERY_DETAIL_*`` limits; a failure only
        leaves that model's fields to the list item and the next layers.
        """
        wire = target.effort_wire
        origin = origin_of_url(target.base_url)
        chosen = [model for model in models if model.kind == KIND_CHAT][:MODEL_DISCOVERY_DETAIL_MAX]
        remaining = deadline - perf_counter()
        if origin is None or not chosen or remaining <= 0:
            return
        site: str = origin
        call: DetailRequest = request
        if call.scope == SCOPE_INSTANCE:
            await self._instance_detail(client, target, detail, models, headers, remaining)
            return
        gate = asyncio.Semaphore(MODEL_DISCOVERY_DETAIL_CONCURRENCY)

        async def one(model: DiscoveredModel) -> None:
            url = render_detail_url(call, base_url=target.base_url, origin=site, model_id=model.id)
            if url is None or origin_of_url(url) != site:
                return
            payload = None if call.body is None else render_detail_body(call.body, model.id)
            async with gate:
                try:
                    status, body = await asyncio.wait_for(
                        self._request(client, call.method, url, headers, payload),
                        timeout=self._detail_timeout,
                    )
                    if status < 400:
                        values = extract(json.loads(body), detail.fields, wire)
                        apply_fields(model, values, SOURCE_UPSTREAM)
                except (TimeoutError, ValueError, _Failure, httpx.HTTPError):
                    return

        await _bounded([one(model) for model in chosen], remaining)

    async def _instance_detail(
        self,
        client: httpx.AsyncClient,
        target: DiscoveryTarget,
        detail: DetailSpec,
        models: list[DiscoveredModel],
        headers: dict[str, str],
        remaining: float,
    ) -> None:
        """One service-wide call (``scope: instance``); its answer fills every listed model."""
        call = detail.request
        origin = origin_of_url(target.base_url)
        if call is None or origin is None:
            return
        url = render_detail_url(call, base_url=target.base_url, origin=origin, model_id="")
        if url is None or origin_of_url(url) != origin:
            return
        try:
            status, body = await asyncio.wait_for(
                self._request(client, call.method, url, headers, call.body),
                timeout=min(self._detail_timeout, remaining),
            )
            if status >= 400:
                return
            values = extract(json.loads(body), detail.fields, target.effort_wire)
        except (TimeoutError, ValueError, _Failure, httpx.HTTPError):
            return
        for model in models:
            apply_fields(model, dict(values), SOURCE_UPSTREAM)

    @staticmethod
    def _log_field_paths(
        target: DiscoveryTarget, spec: ModelListSpec, url: str, models: list[DiscoveredModel]
    ) -> None:
        """One line with the first list item's field paths (names only, never values).

        Lets a field of an unfamiliar list be added to the preset data from the
        log alone; no URL path or query, no header, no value is written.
        """
        logger.info(
            "model_list_fields preset=%s provider=%s host=%s format=%s items=%s paths=%s",
            target.preset.id if target.preset is not None else None,
            target.provider.id if target.provider is not None else None,
            _host_of(url),
            spec.format,
            len(models),
            field_paths(models[0].raw) if models else [],
        )

    def _failure(
        self,
        target: DiscoveryTarget,
        source: dict[str, str] | None,
        code: str,
        http_status: int | None,
        started: float,
        locale: str,
        trace_id: str | None = None,
    ) -> dict[str, Any]:
        parsed = urlparse(target.base_url)
        host = (parsed.hostname or "").lower()
        try:
            port = parsed.port or _DEFAULT_PORTS.get(parsed.scheme)
        except ValueError:
            port = None
        logger.info(
            "model discovery failed preset=%s provider=%s host=%s code=%s status=%s trace_id=%s",
            target.preset.id if target.preset is not None else None,
            target.provider.id if target.provider is not None else None,
            host,
            code,
            http_status,
            trace_id,
        )
        return {
            "ok": False,
            "source": source,
            "elapsed_ms": int((perf_counter() - started) * 1000),
            "error": {
                "code": code,
                "message": discovery_message(code, locale),
                "detail": {
                    "host": host or None,
                    "port": port,
                    "local": is_local_host(host) if host else False,
                    "http_status": http_status,
                },
            },
        }


__all__ = [
    "ANTHROPIC_VERSION",
    "HINT_SOURCE_PRESET",
    "ClientFactory",
    "DiscoveredModel",
    "DiscoveryTarget",
    "ModelDiscoverer",
    "apply_fields",
    "apply_hint",
    "apply_list_defaults",
    "apply_ollama_show",
    "apply_user",
    "configured_names",
    "default_model_list",
    "discovery_message",
    "draft_target",
    "field_paths",
    "fill_new_entry",
    "parse_anthropic_page",
    "parse_ollama_tags",
    "parse_openai_models",
    "render_list_url",
    "saved_target",
]
