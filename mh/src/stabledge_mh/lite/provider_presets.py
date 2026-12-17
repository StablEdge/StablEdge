"""Provider presets of the Me core (model page data structure v0.2 §2).

A preset is what the user picks under "add a provider": one vendor or one
self-hosted server, with one or more connections (provider type, address,
auth style and how its model list is fetched). Everything that differs
between vendors lives in ``data/provider_presets.yaml``; this module only
validates and renders that data, it never branches on a vendor.

Loading never stops the core. A broken entry is skipped with a warning
(``GET /v1/config/status`` -> ``presets.warnings``):

* a connection whose ``type`` is unknown or not served by this distribution
  is dropped; a preset left without connections is dropped;
* a ``probe`` that is not a loopback address is dropped;
* unknown fields only warn.

Only a file that cannot be parsed at all leaves the catalogue empty.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import yaml

from stabledge_mh.domain.models.wire_rules import WireRules, merge_wire_rules, parse_wire_rules
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.lite.capability_fields import (
    CAPABILITY_KEYS,
    OP_LEVELS,
    DetailSpec,
    EffortWire,
    FieldRule,
    ThinkingSwitch,
    efforts_from_levels,
    parse_detail,
    parse_effort_wire,
    parse_field_rules,
    parse_thinking_switch,
    split_path,
)
from stabledge_mh.lite.config_loader import (
    default_auth_style,
    default_base_urls,
    is_local_host,
    llm_runtime_types,
)
from stabledge_mh.lite.config_model import (
    AUTH_STYLE_BEARER,
    AUTH_STYLE_NONE,
    AUTH_STYLES,
    ISSUE_SEVERITY_WARNING,
    ConfigIssue,
    LiteProviderEntry,
)
from stabledge_mh.lite.constants import LOCALE_EN_US, LOCALE_ZH_CN, PROVIDER_PRESETS_SCHEMA_VERSION
from stabledge_mh.lite.upstream_pricing import PriceKeys, parse_price_keys

logger = get_logger("model_hub.lite.provider_presets")

PRESETS_FILE = Path(__file__).resolve().parent / "data" / "provider_presets.yaml"

GROUP_LOCAL = "local"
GROUP_CLOUD = "cloud"
GROUP_GATEWAY = "gateway"
GROUP_CUSTOM = "custom"
# Display order of the groups in "add a provider".
GROUPS: tuple[str, ...] = (GROUP_LOCAL, GROUP_CLOUD, GROUP_GATEWAY, GROUP_CUSTOM)
_GROUP_TITLES: dict[str, tuple[str, str]] = {
    GROUP_LOCAL: ("本机和自部署", "Local & self-hosted"),
    GROUP_CLOUD: ("云服务", "Cloud services"),
    GROUP_GATEWAY: ("自建网关", "Self-hosted gateways"),
    GROUP_CUSTOM: ("自定义", "Custom"),
}

FORMAT_OPENAI_MODELS = "openai_models"
FORMAT_ANTHROPIC_MODELS = "anthropic_models"
FORMAT_OLLAMA_TAGS = "ollama_tags"
# Any JSON list located by ``items_path`` (P-005: native lists of local engines
# and clouds that are not OpenAI-shaped); one page only.
FORMAT_JSON_LIST = "json_list"
MODEL_LIST_FORMATS: frozenset[str] = frozenset(
    {FORMAT_OPENAI_MODELS, FORMAT_ANTHROPIC_MODELS, FORMAT_OLLAMA_TAGS, FORMAT_JSON_LIST}
)
DETAIL_OLLAMA_SHOW = "ollama_show"
MODEL_LIST_DETAILS: frozenset[str] = frozenset({DETAIL_OLLAMA_SHOW})

KIND_CHAT = "chat"
KIND_EMBEDDING = "embedding"
KIND_IMAGE = "image"
KIND_AUDIO = "audio"
KIND_VIDEO = "video"
KIND_UNKNOWN = "unknown"
MODEL_KINDS: frozenset[str] = frozenset(
    {KIND_CHAT, KIND_EMBEDDING, KIND_IMAGE, KIND_AUDIO, KIND_VIDEO, KIND_UNKNOWN}
)
PLACEHOLDER_BASE_URL = "{base_url}"
PLACEHOLDER_ORIGIN = "{origin}"
_PLACEHOLDERS: frozenset[str] = frozenset({"base_url", "origin"})
_PLACEHOLDER_RE = re.compile(r"\{([^{}]*)\}")
PRESET_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,40}$")
_LOOPBACK_HOSTS: frozenset[str] = frozenset({"127.0.0.1", "localhost", "::1"})
_HTTP_SCHEMES: frozenset[str] = frozenset({"http", "https"})
_CONTEXT_WINDOW_RANGE = (1024, 10_000_000)
_TEXT_MAX = 300
_LOCALES: frozenset[str] = frozenset({LOCALE_ZH_CN, LOCALE_EN_US})

_TOP_KEYS = frozenset({"schema_version", "kind_rules", "model_list_defaults", "presets"})
_LIST_DEFAULTS_KEYS = frozenset({"fields"})
_KIND_RULE_KEYS = frozenset({"kind", "pattern"})
_PRESET_KEYS = frozenset(
    {
        "id",
        "group",
        "order",
        "label",
        "subtitle",
        "logo",
        "key",
        "probe",
        "start_hint",
        "docs_url",
        "connections",
        "suggested_models",
    }
)
_KEY_KEYS = frozenset({"required", "get_url"})
_PROBE_KEYS = frozenset({"url", "expect_json_key"})
_CONNECTION_KEYS = frozenset(
    {
        "id",
        "label",
        "type",
        "base_url",
        "auth_style",
        "model_list",
        "effort_wire",
        "effort_levels",
        "thinking_switch",
        "wire_rules",
    }
)
_MODEL_LIST_KEYS = frozenset(
    {"format", "url", "detail", "items_path", "id_path", "label_path", "price_keys"}
)
_JSON_LIST_PATH_KEYS: tuple[str, ...] = ("items_path", "id_path", "label_path")
_HINT_KEYS = frozenset({"id", "label", "context_window", "capabilities"})

LocalText = tuple[str, str]  # (zh-CN, en-US)


@dataclass(frozen=True, slots=True)
class ModelHint:
    """One ``suggested_models`` item: fills gaps of a listed model, or is a candidate."""

    id: str
    label: str | None = None
    context_window: int | None = None
    capabilities: dict[str, bool] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class ModelListSpec:
    """How a connection lists its models (§3.2).

    :ivar url: template; only ``{base_url}`` and ``{origin}`` are filled in,
        and it always starts with one of them so a list request never leaves
        the provider's own address.
    :ivar detail: ``None``; a legacy name (``ollama_show``); or the object form
        (:class:`DetailSpec`, P-005): data paths from the list item or a
        per-model detail answer onto the generic capability fields.
    """

    format: str
    url: str
    detail: str | DetailSpec | None = None
    # ``json_list`` only: dotted paths (no ``*``); ``items_path`` "" = the
    # answer itself is the list.
    items_path: str = ""
    id_path: str = "id"
    label_path: str | None = None
    # Where a list item carries its own price; ``None`` = no prices.
    price_keys: PriceKeys | None = None


@dataclass(frozen=True, slots=True)
class PresetConnection:
    """One way to reach the preset's service.

    :ivar base_url: ``None`` = the type's ``default_base_url``; ``""`` = the
        user must enter one.
    :ivar auth_style: ``None`` = the type's default.
    """

    id: str
    type: str
    label: LocalText | None = None
    base_url: str | None = None
    auth_style: str | None = None
    model_list: ModelListSpec | None = None
    # How a bare effort level name found upstream is sent (builds
    # ``thinking_efforts[].wire``); ``None`` = menu only, no wire.
    effort_wire: EffortWire | None = None
    # Effort levels of the service (vendor docs); a thinking model without its
    # own ``thinking_efforts`` inherits them as its menu (P-040).
    effort_levels: tuple[str, ...] = ()
    # How thinking is turned on / off on a generic type; the provider entry may
    # override it (``config.thinking_switch``).
    thinking_switch: ThinkingSwitch | None = None
    # How the upstream deviates from the protocol baseline (T5); the provider
    # and model entries may override single keys (``config.wire_rules``).
    wire_rules: WireRules | None = None

    @property
    def base_url_required(self) -> bool:
        return self.base_url == ""

    def resolved_base_url(self) -> str:
        if self.base_url is not None:
            return self.base_url
        return default_base_urls().get(self.type, "")

    def resolved_auth_style(self) -> str:
        return self.auth_style or default_auth_style(self.type)

    def auth_style_for(self, *, has_key: bool) -> str:
        """Auth style to use; a keyless connection the user gave a key to uses the
        type's keyed default instead of ``none`` (Me model page, 12-09).
        """
        style = self.resolved_auth_style()
        if has_key and style == AUTH_STYLE_NONE:
            return keyed_auth_style(self.type)
        return style

    def provider_config_defaults(
        self, *, has_key: bool, key_optional: bool, base_url: str | None
    ) -> dict[str, str]:
        """``base_url`` / ``auth_style`` a new provider of this connection needs written.

        Only what differs from the type's own defaults: a type default address
        (``base_url: null``) or a user-entered one (``""``) is not written, and
        neither is the type's default auth style. ``base_url`` is the address
        the user entered, if any. A preset whose key is optional, saved without
        a key for a loopback / private address, gets ``none`` (no key is ever
        asked for); a public address keeps the keyed default.
        """
        result: dict[str, str] = {}
        if self.base_url:
            result["base_url"] = self.base_url
        style = self.auth_style_for(has_key=has_key)
        address = base_url or self.resolved_base_url()
        if (
            not has_key
            and key_optional
            and address
            and is_local_host((urlparse(address).hostname or "").lower())
        ):
            style = AUTH_STYLE_NONE
        if style != default_auth_style(self.type):
            result["auth_style"] = style
        return result


@dataclass(frozen=True, slots=True)
class PresetProbe:
    url: str
    expect_json_key: str | None = None


@dataclass(frozen=True, slots=True)
class ProviderPreset:
    id: str
    group: str
    order: int
    label: LocalText
    logo: str
    key_required: bool
    connections: tuple[PresetConnection, ...]
    subtitle: LocalText | None = None
    key_get_url: str | None = None
    probe: PresetProbe | None = None
    start_hint: LocalText | None = None
    docs_url: str | None = None
    suggested_models: tuple[ModelHint, ...] = ()

    def connection(self, connection_id: str | None) -> PresetConnection | None:
        """The named connection; ``None`` picks the first (the default)."""
        if connection_id is None:
            return self.connections[0] if self.connections else None
        for item in self.connections:
            if item.id == connection_id:
                return item
        return None

    def hint(self, model_name: str) -> ModelHint | None:
        for item in self.suggested_models:
            if item.id == model_name:
                return item
        return None


@dataclass(frozen=True, slots=True)
class KindRule:
    kind: str
    pattern: re.Pattern[str]


@dataclass(frozen=True, slots=True)
class PresetCatalog:
    """The loaded presets.

    :ivar list_defaults: ``model_list_defaults.fields``: paths read from every
        listed model of every format, after the connection's own ``detail``
        fields; they only fill what is still empty (field names live in the
        data, not in the parser).
    """

    presets: tuple[ProviderPreset, ...] = ()
    kind_rules: tuple[KindRule, ...] = ()
    warnings: tuple[ConfigIssue, ...] = ()
    list_defaults: tuple[FieldRule, ...] = ()

    def preset(self, preset_id: str | None) -> ProviderPreset | None:
        if preset_id is None:
            return None
        for item in self.presets:
            if item.id == preset_id:
                return item
        return None

    def kind_of(self, model_name: str) -> str:
        """Use of a model judged by its name only (``kind_rules``); default ``chat``."""
        for rule in self.kind_rules:
            if rule.pattern.search(model_name):
                return rule.kind
        return KIND_CHAT


def keyed_auth_style(provider_type: str) -> str:
    """The type's default auth style, or ``bearer`` if that default is ``none``."""
    style = default_auth_style(provider_type)
    return AUTH_STYLE_BEARER if style == AUTH_STYLE_NONE else style


# ----- loading -----


def _is_loopback_url(url: str) -> bool:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    return parsed.scheme in _HTTP_SCHEMES and host in _LOOPBACK_HOSTS


def _is_plain_http_url(url: str) -> bool:
    parsed = urlparse(url)
    return (
        parsed.scheme in _HTTP_SCHEMES
        and bool(parsed.hostname)
        and parsed.username is None
        and parsed.password is None
        and not parsed.query
    )


class _Skip(Exception):
    """The entry being read is dropped; the warning was already recorded."""


class _Loader:
    def __init__(self) -> None:
        self._warnings: list[ConfigIssue] = []
        self._llm_types = llm_runtime_types()
        self._default_urls = default_base_urls()

    def _warn(self, path: str, message: str, rule: str) -> None:
        self._warnings.append(
            ConfigIssue(path, None, message, rule, severity=ISSUE_SEVERITY_WARNING)
        )

    def _skip(self, path: str, message: str, rule: str) -> _Skip:
        self._warn(path, message, rule)
        return _Skip()

    def _unknown(self, mapping: dict[str, Any], allowed: frozenset[str], path: str) -> None:
        for key in mapping:
            if key not in allowed:
                self._warn(f"{path}/{key}", f"unknown field '{key}' ignored", "unknown")

    def _mapping(self, value: Any, path: str) -> dict[str, Any]:
        if not isinstance(value, dict):
            raise self._skip(path, "must be a mapping", "type")
        return value

    def _text(self, value: Any, path: str, *, required: bool) -> LocalText | None:
        if value is None:
            if required:
                raise self._skip(path, "is required", "required")
            return None
        if isinstance(value, str) and value.strip():
            return (value[:_TEXT_MAX], value[:_TEXT_MAX])
        if not isinstance(value, dict):
            raise self._skip(path, "must be a string or {zh-CN, en-US}", "type")
        self._unknown(value, _LOCALES, path)
        english = value.get(LOCALE_EN_US)
        chinese = value.get(LOCALE_ZH_CN, english)
        if not isinstance(english, str) or not english.strip() or not isinstance(chinese, str):
            raise self._skip(f"{path}/{LOCALE_EN_US}", "en-US text is required", "required")
        return (chinese[:_TEXT_MAX], english[:_TEXT_MAX])

    def _optional_url(self, value: Any, path: str) -> str | None:
        if value is None:
            return None
        if not isinstance(value, str) or not _is_plain_http_url(value):
            self._warn(path, "must be an http(s) URL; ignored", "format")
            return None
        return value

    # ----- document -----
    def load(self, text: str) -> PresetCatalog:
        try:
            data = yaml.safe_load(text)
        except yaml.YAMLError as exc:
            self._warn("", f"provider presets are not valid YAML: {exc}", "syntax")
            return PresetCatalog(warnings=tuple(self._warnings))
        if not isinstance(data, dict):
            self._warn("", "provider presets must be a mapping", "type")
            return PresetCatalog(warnings=tuple(self._warnings))
        self._unknown(data, _TOP_KEYS, "")
        if data.get("schema_version") != PROVIDER_PRESETS_SCHEMA_VERSION:
            self._warn(
                "/schema_version",
                f"expected schema_version {PROVIDER_PRESETS_SCHEMA_VERSION}",
                "enum",
            )
        rules = self._kind_rules(data.get("kind_rules"))
        list_defaults = self._list_defaults(data.get("model_list_defaults"))
        presets = self._presets(data.get("presets"))
        return PresetCatalog(
            presets=tuple(presets),
            kind_rules=tuple(rules),
            warnings=tuple(self._warnings),
            list_defaults=list_defaults,
        )

    def _list_defaults(self, value: Any) -> tuple[FieldRule, ...]:
        """``model_list_defaults: {fields: {...}}``; a bad block only warns (no defaults)."""
        if value is None:
            return ()
        path = "/model_list_defaults"
        if not isinstance(value, dict):
            self._warn(path, "must be a mapping {fields}; ignored", "type")
            return ()
        self._unknown(value, _LIST_DEFAULTS_KEYS, path)
        return parse_field_rules(value.get("fields"), f"{path}/fields", self._warn)

    def _kind_rules(self, value: Any) -> list[KindRule]:
        rules: list[KindRule] = []
        if value is None:
            return rules
        if not isinstance(value, list):
            self._warn("/kind_rules", "must be a list; ignored", "type")
            return rules
        for index, raw in enumerate(value):
            path = f"/kind_rules/{index}"
            try:
                mapping = self._mapping(raw, path)
                self._unknown(mapping, _KIND_RULE_KEYS, path)
                kind = mapping.get("kind")
                pattern = mapping.get("pattern")
                if kind not in MODEL_KINDS:
                    raise self._skip(
                        f"{path}/kind", f"must be one of {sorted(MODEL_KINDS)}", "enum"
                    )
                if not isinstance(pattern, str) or not pattern:
                    raise self._skip(f"{path}/pattern", "must be a regular expression", "type")
                try:
                    compiled = re.compile(pattern, re.IGNORECASE)
                except re.error as exc:
                    raise self._skip(
                        f"{path}/pattern", f"invalid pattern: {exc}", "format"
                    ) from exc
            except _Skip:
                continue
            rules.append(KindRule(kind=str(kind), pattern=compiled))
        return rules

    def _presets(self, value: Any) -> list[ProviderPreset]:
        result: list[ProviderPreset] = []
        if not isinstance(value, list):
            self._warn("/presets", "must be a list", "type")
            return result
        seen: set[str] = set()
        for index, raw in enumerate(value):
            path = f"/presets/{index}"
            try:
                preset = self._preset(raw, path)
            except _Skip:
                continue
            if preset.id in seen:
                self._warn(f"{path}/id", f"duplicate preset id '{preset.id}'; skipped", "conflict")
                continue
            seen.add(preset.id)
            result.append(preset)
        return result

    def _preset(self, raw: Any, path: str) -> ProviderPreset:
        mapping = self._mapping(raw, path)
        self._unknown(mapping, _PRESET_KEYS, path)
        preset_id = mapping.get("id")
        if not isinstance(preset_id, str) or not PRESET_ID_RE.match(preset_id):
            raise self._skip(f"{path}/id", "must match ^[a-z0-9][a-z0-9-]{1,40}$", "pattern")
        group = mapping.get("group")
        if group not in GROUPS:
            raise self._skip(f"{path}/group", f"must be one of {list(GROUPS)}", "enum")
        order = mapping.get("order")
        if isinstance(order, bool) or not isinstance(order, int):
            raise self._skip(f"{path}/order", "must be an integer", "type")
        logo = mapping.get("logo")
        if not isinstance(logo, str) or not logo:
            raise self._skip(f"{path}/logo", "is required", "required")
        key = self._mapping(mapping.get("key"), f"{path}/key")
        self._unknown(key, _KEY_KEYS, f"{path}/key")
        key_required = key.get("required")
        if not isinstance(key_required, bool):
            raise self._skip(f"{path}/key/required", "must be true or false", "type")
        connections = self._connections(mapping.get("connections"), f"{path}/connections")
        if not connections:
            raise self._skip(
                path, f"preset '{preset_id}' has no usable connection; skipped", "empty"
            )
        return ProviderPreset(
            id=preset_id,
            group=str(group),
            order=order,
            label=self._text(mapping.get("label"), f"{path}/label", required=True) or ("", ""),
            logo=logo,
            key_required=key_required,
            key_get_url=self._optional_url(key.get("get_url"), f"{path}/key/get_url"),
            connections=tuple(connections),
            subtitle=self._soft_text(mapping.get("subtitle"), f"{path}/subtitle"),
            probe=self._probe(mapping.get("probe"), f"{path}/probe"),
            start_hint=self._soft_text(mapping.get("start_hint"), f"{path}/start_hint"),
            docs_url=self._optional_url(mapping.get("docs_url"), f"{path}/docs_url"),
            suggested_models=tuple(
                self._hints(mapping.get("suggested_models"), f"{path}/suggested_models")
            ),
        )

    def _soft_text(self, value: Any, path: str) -> LocalText | None:
        """Optional text: a bad value is dropped, the preset stays."""
        try:
            return self._text(value, path, required=False)
        except _Skip:
            return None

    def _probe(self, value: Any, path: str) -> PresetProbe | None:
        if value is None:
            return None
        try:
            mapping = self._mapping(value, path)
        except _Skip:
            return None
        self._unknown(mapping, _PROBE_KEYS, path)
        url = mapping.get("url")
        if not isinstance(url, str) or not _is_loopback_url(url):
            self._warn(f"{path}/url", "probe must be a loopback http(s) URL; removed", "format")
            return None
        expect = mapping.get("expect_json_key")
        if expect is not None and (not isinstance(expect, str) or not expect):
            self._warn(f"{path}/expect_json_key", "must be a non-empty string; ignored", "type")
            expect = None
        return PresetProbe(url=url, expect_json_key=expect)

    def _connections(self, value: Any, path: str) -> list[PresetConnection]:
        result: list[PresetConnection] = []
        if not isinstance(value, list) or not value:
            self._warn(path, "at least one connection is required", "required")
            return result
        seen: set[str] = set()
        for index, raw in enumerate(value):
            item_path = f"{path}/{index}"
            try:
                connection = self._connection(raw, item_path)
            except _Skip:
                continue
            if connection.id in seen:
                self._warn(
                    f"{item_path}/id", f"duplicate connection id '{connection.id}'", "conflict"
                )
                continue
            seen.add(connection.id)
            result.append(connection)
        return result

    def _connection(self, raw: Any, path: str) -> PresetConnection:
        mapping = self._mapping(raw, path)
        self._unknown(mapping, _CONNECTION_KEYS, path)
        connection_id = mapping.get("id")
        if not isinstance(connection_id, str) or not PRESET_ID_RE.match(connection_id):
            raise self._skip(f"{path}/id", "must match ^[a-z0-9][a-z0-9-]{1,40}$", "pattern")
        provider_type = mapping.get("type")
        if not isinstance(provider_type, str) or provider_type not in self._llm_types:
            raise self._skip(
                f"{path}/type",
                f"provider type '{provider_type}' is not served by this core; connection skipped",
                "unsupported_type",
            )
        base_url = mapping.get("base_url")
        if base_url is None and provider_type not in self._default_urls:
            raise self._skip(
                f"{path}/base_url",
                f"type '{provider_type}' has no default address; write one or \"\"",
                "required",
            )
        if base_url is not None and (
            not isinstance(base_url, str) or (base_url and not _is_plain_http_url(base_url))
        ):
            raise self._skip(f"{path}/base_url", 'must be an http(s) URL or ""', "format")
        auth_style = mapping.get("auth_style")
        if auth_style is not None and auth_style not in AUTH_STYLES:
            raise self._skip(f"{path}/auth_style", f"must be one of {sorted(AUTH_STYLES)}", "enum")
        if auth_style == AUTH_STYLE_NONE and base_url:
            host = urlparse(base_url).hostname or ""
            if not is_local_host(host):
                raise self._skip(
                    f"{path}/auth_style",
                    "auth_style 'none' is only allowed for loopback or private addresses",
                    "format",
                )
        label = None
        try:
            label = self._text(mapping.get("label"), f"{path}/label", required=False)
        except _Skip:
            label = None
        model_list = self._model_list(mapping.get("model_list"), f"{path}/model_list")
        effort_wire = parse_effort_wire(
            mapping.get("effort_wire"), f"{path}/effort_wire", self._warn
        )
        detail = model_list.detail if model_list is not None else None
        if (
            isinstance(detail, DetailSpec)
            and effort_wire is None
            and any(rule.op == OP_LEVELS for rule in detail.fields)
        ):
            self._warn(
                f"{path}/effort_wire",
                "levels found upstream become a menu without wire (no effort_wire)",
                "required",
            )
        return PresetConnection(
            id=connection_id,
            type=provider_type,
            label=label,
            base_url=base_url,
            auth_style=auth_style,
            model_list=model_list,
            effort_wire=effort_wire,
            effort_levels=self._effort_levels(
                mapping.get("effort_levels"), f"{path}/effort_levels", effort_wire
            ),
            thinking_switch=parse_thinking_switch(
                mapping.get("thinking_switch"), f"{path}/thinking_switch", self._warn
            ),
            wire_rules=parse_wire_rules(
                mapping.get("wire_rules"), f"{path}/wire_rules", self._warn
            ),
        )

    def _effort_levels(self, value: Any, path: str, wire: EffortWire | None) -> tuple[str, ...]:
        """``effort_levels``: a list of level names; anything else is ignored."""
        if value is None:
            return ()
        if not isinstance(value, list) or not all(
            isinstance(item, str) and item.strip() for item in value
        ):
            self._warn(path, "must be a list of level names; ignored", "type")
            return ()
        if wire is None:
            self._warn(path, "levels become a menu without wire (no effort_wire)", "required")
        return tuple(item.strip() for item in value)

    def _model_list(self, value: Any, path: str) -> ModelListSpec | None:
        """A bad ``model_list`` is dropped (the UI falls back to typing names)."""
        if value is None:
            return None
        try:
            mapping = self._mapping(value, path)
            self._unknown(mapping, _MODEL_LIST_KEYS, path)
            fmt = mapping.get("format")
            if fmt not in MODEL_LIST_FORMATS:
                raise self._skip(
                    f"{path}/format", f"must be one of {sorted(MODEL_LIST_FORMATS)}", "enum"
                )
            url = mapping.get("url")
            if not isinstance(url, str) or not url.startswith(
                (PLACEHOLDER_BASE_URL, PLACEHOLDER_ORIGIN)
            ):
                raise self._skip(f"{path}/url", "must start with {base_url} or {origin}", "format")
            unknown = set(_PLACEHOLDER_RE.findall(url)) - _PLACEHOLDERS
            if unknown:
                raise self._skip(f"{path}/url", f"unknown placeholders {sorted(unknown)}", "format")
            paths = self._json_list_paths(mapping, str(fmt), path)
            raw_detail = mapping.get("detail")
            detail: str | DetailSpec | None = None
            if isinstance(raw_detail, dict):
                detail = parse_detail(raw_detail, f"{path}/detail", self._warn)
            elif raw_detail in MODEL_LIST_DETAILS:
                detail = str(raw_detail)
            elif raw_detail is not None:
                self._warn(f"{path}/detail", f"unknown detail '{raw_detail}'; ignored", "enum")
            price_keys = parse_price_keys(
                mapping.get("price_keys"), f"{path}/price_keys", self._warn
            )
        except _Skip:
            return None
        return ModelListSpec(
            format=str(fmt), url=url, detail=detail, price_keys=price_keys, **paths
        )

    def _json_list_paths(self, mapping: dict[str, Any], fmt: str, path: str) -> dict[str, Any]:
        """``items_path`` / ``id_path`` / ``label_path``; only ``json_list`` may set them."""
        given = {key: mapping[key] for key in _JSON_LIST_PATH_KEYS if key in mapping}
        if fmt != FORMAT_JSON_LIST:
            for key in given:
                self._warn(
                    f"{path}/{key}", f"only for format {FORMAT_JSON_LIST}; ignored", "unknown"
                )
            return {}
        if "items_path" not in given:
            raise self._skip(f"{path}/items_path", "required for json_list", "required")
        for key, value in given.items():
            if value is None and key == "label_path":
                continue
            if value == "" and key == "items_path":
                continue
            if (
                not isinstance(value, str)
                or any(mark in value for mark in "*?[")
                or split_path(value) is None
            ):
                raise self._skip(f"{path}/{key}", "must be a dotted path, no wildcards", "format")
        return given

    def _hints(self, value: Any, path: str) -> list[ModelHint]:
        hints: list[ModelHint] = []
        if value is None:
            return hints
        if not isinstance(value, list):
            self._warn(path, "must be a list; ignored", "type")
            return hints
        for index, raw in enumerate(value):
            item_path = f"{path}/{index}"
            try:
                hints.append(self._hint(raw, item_path))
            except _Skip:
                continue
        return hints

    def _hint(self, raw: Any, path: str) -> ModelHint:
        mapping = self._mapping(raw, path)
        self._unknown(mapping, _HINT_KEYS, path)
        model_id = mapping.get("id")
        if not isinstance(model_id, str) or not model_id.strip():
            raise self._skip(f"{path}/id", "is required", "required")
        label = mapping.get("label")
        if label is not None and not isinstance(label, str):
            self._warn(f"{path}/label", "must be a string; ignored", "type")
            label = None
        window = mapping.get("context_window")
        low, high = _CONTEXT_WINDOW_RANGE
        if window is not None and (
            isinstance(window, bool) or not isinstance(window, int) or not low <= window <= high
        ):
            self._warn(f"{path}/context_window", f"must be an integer {low}-{high}", "type")
            window = None
        capabilities: dict[str, bool] = {}
        raw_caps = mapping.get("capabilities")
        if isinstance(raw_caps, dict):
            for name, flag in raw_caps.items():
                if name in CAPABILITY_KEYS and isinstance(flag, bool):
                    capabilities[name] = flag
                else:
                    self._warn(f"{path}/capabilities/{name}", "unknown capability", "unknown")
        elif raw_caps is not None:
            self._warn(f"{path}/capabilities", "must be a mapping; ignored", "type")
        return ModelHint(id=model_id, label=label, context_window=window, capabilities=capabilities)


def load_presets(text: str) -> PresetCatalog:
    """Validate preset YAML; never raises for content problems."""
    return _Loader().load(text)


@lru_cache(maxsize=1)
def preset_catalog() -> PresetCatalog:
    """The built-in presets, loaded once per process."""
    try:
        text = PRESETS_FILE.read_text(encoding="utf-8")
    except OSError as exc:
        logger.warning("provider presets unreadable: %s", exc)
        issue = ConfigIssue(
            "", None, f"provider presets unreadable: {exc}", "io", severity=ISSUE_SEVERITY_WARNING
        )
        return PresetCatalog(warnings=(issue,))
    catalog = load_presets(text)
    if catalog.warnings:
        logger.warning("provider presets loaded with %d warning(s)", len(catalog.warnings))
    return catalog


def _no_warning(path: str, message: str, rule: str) -> None:
    """Saved entries were validated on load; a value that fails here just counts as unset."""


def provider_controls(
    catalog: PresetCatalog, provider: LiteProviderEntry
) -> tuple[ThinkingSwitch | None, EffortWire | None]:
    """``(thinking_switch, effort_wire)`` of a saved LLM entry.

    A key present in the entry's ``config`` wins (``null`` = explicitly none);
    otherwise the preset connection's value applies, and only while the
    connection still has the entry's type.
    """
    preset = catalog.preset(provider.preset)
    connection = preset.connection(provider.connection) if preset is not None else None
    if connection is not None and connection.type != provider.type:
        connection = None
    options = provider.config
    if "thinking_switch" in options:
        switch = parse_thinking_switch(options["thinking_switch"], "", _no_warning)
    else:
        switch = connection.thinking_switch if connection is not None else None
    if "effort_wire" in options:
        wire = parse_effort_wire(options["effort_wire"], "", _no_warning)
    else:
        wire = connection.effort_wire if connection is not None else None
    return switch, wire


def provider_wire_rules(
    catalog: PresetCatalog,
    provider: LiteProviderEntry,
    model_options: dict[str, Any] | None = None,
) -> WireRules | None:
    """Wire rules of a saved LLM entry: connection < provider entry < model entry.

    The preset connection counts only while it still has the entry's type
    (like :func:`provider_controls`); each level overrides single keys, also
    back to the baseline (``auto_cache_breakpoints: false`` turns it off).
    """
    preset = catalog.preset(provider.preset)
    connection = preset.connection(provider.connection) if preset is not None else None
    if connection is not None and connection.type != provider.type:
        connection = None
    rules = connection.wire_rules if connection is not None else None
    for options in (provider.config, model_options or {}):
        raw = options.get("wire_rules")
        if raw is not None:
            own = parse_wire_rules(raw, "", _no_warning)
            explicit = tuple(str(key) for key in raw) if isinstance(raw, dict) else ()
            rules = merge_wire_rules(rules, own, explicit)
    return rules


def connection_effort_levels(
    catalog: PresetCatalog, provider: LiteProviderEntry
) -> tuple[str, ...]:
    """Effort levels of the entry's preset connection (only while it has the entry's type)."""
    preset = catalog.preset(provider.preset)
    connection = preset.connection(provider.connection) if preset is not None else None
    if connection is None or connection.type != provider.type:
        return ()
    return connection.effort_levels


def inherited_efforts(
    catalog: PresetCatalog, provider: LiteProviderEntry
) -> list[dict[str, Any]] | None:
    """The connection-level menu a thinking model without its own list inherits.

    Each option's ``wire`` comes from the entry's ``effort_wire`` (see
    :func:`provider_controls`). ``None`` when the connection declares no levels.
    """
    levels = connection_effort_levels(catalog, provider)
    if not levels:
        return None
    _, wire = provider_controls(catalog, provider)
    return efforts_from_levels(list(levels), wire)


# ----- views (GET /v1/config/provider-presets) -----


def _pick(text: LocalText | None, locale: str) -> str | None:
    if text is None:
        return None
    return text[0] if locale == LOCALE_ZH_CN else text[1]


def _all_locales(text: LocalText) -> dict[str, str]:
    """Every language of a text, keyed by locale (a single-string text fills each key)."""
    return {LOCALE_ZH_CN: text[0], LOCALE_EN_US: text[1]}


def hint_view(hint: ModelHint, catalog: PresetCatalog) -> dict[str, Any]:
    """Same keys as a discovered model (§3.1), so the UI renders both alike."""
    return {
        "id": hint.id,
        "label": hint.label or hint.id,
        "kind": catalog.kind_of(hint.id),
        "context_window": hint.context_window,
        "capabilities": dict(hint.capabilities),
    }


def detail_view(detail: str | DetailSpec | None) -> str | dict[str, Any] | None:
    """Legacy names stay strings; the object form shows its request and target fields."""
    if isinstance(detail, DetailSpec):
        return detail.to_view()
    return detail


def connection_view(connection: PresetConnection, locale: str) -> dict[str, Any]:
    model_list = connection.model_list
    return {
        "id": connection.id,
        "label": _pick(connection.label, locale),
        "type": connection.type,
        "base_url": connection.resolved_base_url(),
        "base_url_required": connection.base_url_required,
        "auth_style": connection.resolved_auth_style(),
        "model_list": (
            None
            if model_list is None
            else {
                "format": model_list.format,
                "url": model_list.url,
                "detail": detail_view(model_list.detail),
            }
        ),
        "effort_wire": (
            None if connection.effort_wire is None else connection.effort_wire.to_dict()
        ),
        "thinking_switch": (
            None if connection.thinking_switch is None else connection.thinking_switch.to_dict()
        ),
    }


def preset_view(preset: ProviderPreset, catalog: PresetCatalog, locale: str) -> dict[str, Any]:
    return {
        "id": preset.id,
        "group": preset.group,
        "order": preset.order,
        "label": _pick(preset.label, locale),
        # All languages, so a provider name that was filled
        # from the preset can be shown in the current UI language.
        "display_names": _all_locales(preset.label),
        "subtitle": _pick(preset.subtitle, locale),
        "logo": preset.logo,
        "key": {"required": preset.key_required, "get_url": preset.key_get_url},
        "probe": None if preset.probe is None else {"url": preset.probe.url},
        "start_hint": _pick(preset.start_hint, locale),
        "docs_url": preset.docs_url,
        "connections": [connection_view(item, locale) for item in preset.connections],
        "suggested_models": [hint_view(item, catalog) for item in preset.suggested_models],
    }


def presets_body(catalog: PresetCatalog, locale: str) -> dict[str, Any]:
    ordered = sorted(catalog.presets, key=lambda p: (GROUPS.index(p.group), p.order, p.id))
    items = [preset_view(item, catalog, locale) for item in ordered]
    return {
        "schema_version": PROVIDER_PRESETS_SCHEMA_VERSION,
        "groups": [
            {"key": key, "title": _GROUP_TITLES[key][0 if locale == LOCALE_ZH_CN else 1]}
            for key in GROUPS
        ],
        "items": items,
        "total": len(items),
    }


def presets_status(catalog: PresetCatalog) -> dict[str, Any]:
    """What ``GET /v1/config/status`` reports about the built-in presets."""
    return {
        "count": len(catalog.presets),
        "warnings": [issue.to_dict() for issue in catalog.warnings],
    }


__all__ = [
    "CAPABILITY_KEYS",
    "DETAIL_OLLAMA_SHOW",
    "FORMAT_ANTHROPIC_MODELS",
    "FORMAT_JSON_LIST",
    "FORMAT_OLLAMA_TAGS",
    "FORMAT_OPENAI_MODELS",
    "GROUPS",
    "KIND_CHAT",
    "KIND_EMBEDDING",
    "MODEL_KINDS",
    "MODEL_LIST_FORMATS",
    "PRESETS_FILE",
    "PRESET_ID_RE",
    "KindRule",
    "ModelHint",
    "ModelListSpec",
    "PresetCatalog",
    "PresetConnection",
    "PresetProbe",
    "ProviderPreset",
    "connection_view",
    "detail_view",
    "keyed_auth_style",
    "hint_view",
    "load_presets",
    "preset_catalog",
    "preset_view",
    "presets_body",
    "presets_status",
    "provider_controls",
    "provider_wire_rules",
    "connection_effort_levels",
    "inherited_efforts",
]
