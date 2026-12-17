"""Typed view of ``config.yaml`` (alignment draft §3.2, §3.5).

Field names follow the team-edition configuration contract v0.2 (providers,
keys, models) and the server pricing schema (``app/api/schemas/request/pricing.py``)
so the desktop form renderer and the calculators can be shared.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from stabledge_mh.lite.constants import (
    CONFIG_SCHEMA_VERSION,
    DEFAULT_DISPLAY_CURRENCY,
    DEFAULT_MAX_REQUEST_BODY_MIB,
    DEFAULT_TASK_RETENTION_DAYS,
    DEFAULT_USAGE_RETENTION_DAYS,
)

AUTH_STYLE_BEARER = "bearer"
AUTH_STYLE_X_API_KEY = "x_api_key"
AUTH_STYLE_NONE = "none"
AUTH_STYLES: frozenset[str] = frozenset({AUTH_STYLE_BEARER, AUTH_STYLE_X_API_KEY, AUTH_STYLE_NONE})

ISSUE_SEVERITY_ERROR = "error"
ISSUE_SEVERITY_WARNING = "warning"


@dataclass(frozen=True, slots=True)
class ConfigIssue:
    """One validation finding, located in the file.

    :ivar path: JSON Pointer into the document (``/models/2/pricing/currency``).
    :ivar line: 1-based line in ``config.yaml``; ``None`` when unknown.
    :ivar rule: machine-readable rule (``required``, ``type``, ``unknown`` ...).
    """

    path: str
    line: int | None
    message: str
    rule: str
    severity: str = ISSUE_SEVERITY_ERROR

    def to_dict(self) -> dict[str, Any]:
        return {
            "path": self.path,
            "line": self.line,
            "message": self.message,
            "rule": self.rule,
            "severity": self.severity,
        }


@dataclass(frozen=True, slots=True)
class LiteServerSettings:
    task_retention_days: int = DEFAULT_TASK_RETENTION_DAYS
    usage_log: bool = True
    usage_retention_days: int = DEFAULT_USAGE_RETENTION_DAYS
    display_currency: str = DEFAULT_DISPLAY_CURRENCY
    max_request_body_mib: int = DEFAULT_MAX_REQUEST_BODY_MIB


@dataclass(frozen=True, slots=True)
class LiteKeyEntry:
    """A key reference; the secret itself lives in the credential source."""

    key_ref: str
    priority: int = 100
    enabled: bool = True


@dataclass(frozen=True, slots=True)
class LiteProviderEntry:
    id: str
    type: str
    name: str
    enabled: bool
    base_url: str | None
    auth_style: str
    timeout_seconds: int | None
    keys: tuple[LiteKeyEntry, ...] = ()
    config: dict[str, Any] = field(default_factory=dict)
    # Model page v0.2 §3.5: which provider preset / connection the entry was made
    # from (logo, model-list format, hints). Optional; an unknown one only warns.
    preset: str | None = None
    connection: str | None = None
    # The type written in the file when it was a retired type read as
    # its replacement (``type``); ``None`` otherwise. Capability-table rules of
    # the old type still match through it.
    legacy_type: str | None = None

    @property
    def needs_key(self) -> bool:
        return self.auth_style != AUTH_STYLE_NONE


@dataclass(frozen=True, slots=True)
class LiteModelPricing:
    """User / Agent supplied unit prices (server pricing field names).

    :ivar prices: ``price_per_*`` fields present in the file, as ``Decimal``.
    :ivar context_gradient: ``{"bands": [...]}`` as written (validated).
    :ivar time_bands: off-peak ``{"timezone", "bands"}`` as written (validated).
    :ivar pricing_table: image / video tier rows as written (validated).
    """

    pricing_mode: str
    currency: str
    prices: dict[str, Decimal] = field(default_factory=dict)
    dimension_multipliers: dict[str, Any] = field(default_factory=dict)
    pricing_table: tuple[dict[str, Any], ...] = ()
    context_gradient: dict[str, Any] | None = None
    time_bands: dict[str, Any] | None = None
    note: str | None = None


@dataclass(frozen=True, slots=True)
class LiteModelEntry:
    model_id: str
    modality: str
    provider: str
    enabled: bool
    display_name: str | None = None
    description: str | None = None
    config: dict[str, Any] = field(default_factory=dict)
    pricing: LiteModelPricing | None = None


@dataclass(frozen=True, slots=True)
class LiteConfig:
    schema_version: int = CONFIG_SCHEMA_VERSION
    server: LiteServerSettings = field(default_factory=LiteServerSettings)
    providers: tuple[LiteProviderEntry, ...] = ()
    models: tuple[LiteModelEntry, ...] = ()

    def provider(self, provider_id: str) -> LiteProviderEntry | None:
        for entry in self.providers:
            if entry.id == provider_id:
                return entry
        return None

    def model(self, model_id: str) -> LiteModelEntry | None:
        for entry in self.models:
            if entry.model_id == model_id:
                return entry
        return None

    def referenced_key_refs(self) -> frozenset[str]:
        return frozenset(key.key_ref for provider in self.providers for key in provider.keys)


EMPTY_CONFIG = LiteConfig()

__all__ = [
    "AUTH_STYLES",
    "AUTH_STYLE_BEARER",
    "AUTH_STYLE_NONE",
    "AUTH_STYLE_X_API_KEY",
    "EMPTY_CONFIG",
    "ISSUE_SEVERITY_ERROR",
    "ISSUE_SEVERITY_WARNING",
    "ConfigIssue",
    "LiteConfig",
    "LiteKeyEntry",
    "LiteModelEntry",
    "LiteModelPricing",
    "LiteProviderEntry",
    "LiteServerSettings",
]
