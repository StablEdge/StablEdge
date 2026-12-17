"""Resource views and document edits for ``/v1/config/{providers,keys,models}`` (§3.4).

The file stays the only source of truth: every write loads ``config.yaml``,
changes the parsed document through :meth:`ConfigStore.mutate` and lets the
same validator as a hand edit decide. This module holds the pure parts:

* building the resource shapes of contract v0.2 §2～§4 (Me variant: ids are
  the file's ``id`` / ``key_ref`` / ``model_id``, ``revision`` is the file
  revision string);
* the document edits (create / patch / delete) as functions of the document;
* turning validator issues (file pointers) into pointers relative to the
  request body.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from stabledge_mh.lite.config_model import (
    ConfigIssue,
    LiteConfig,
    LiteKeyEntry,
    LiteModelEntry,
    LiteModelPricing,
    LiteProviderEntry,
)
from stabledge_mh.lite.constants import (
    CREDENTIAL_IN_USE,
    MODALITY_IMAGE,
    MODALITY_LLM,
    MODALITY_VIDEO,
    MODALITY_VOICE,
    MODEL_CONFIG_CONFLICT,
    MODEL_CONFIG_INVALID,
    MODEL_CONFIG_NOT_FOUND,
    ORIGIN_NOT_TRUSTED,
)
from stabledge_mh.lite.credentials import CredentialBroker
from stabledge_mh.lite.errors import LiteHttpError
from stabledge_mh.lite.origins import TrustStore
from stabledge_mh.lite.registry import (
    PROVIDER_STATUS_DISABLED,
    PROVIDER_STATUS_ERROR,
    PROVIDER_STATUS_OK,
    PROVIDER_STATUS_PENDING_TRUST,
    effective_base_url,
    effective_origin,
    effective_origins,
    model_thinking_efforts,
    provider_status,
    resolved_max_output_tokens,
    type_serves_modality,
)
from stabledge_mh.lite.test_results import TestOutcome, TestResults

KEY_ERROR_SECRET_MISSING = "SECRET_MISSING"
REASON_MODEL_DISABLED = "model_disabled"
REASON_PROVIDER_DISABLED = "provider_disabled"
REASON_NO_ENABLED_KEY = "no_enabled_key"
REASON_PENDING_TRUST = "pending_trust"
REASON_NO_BASE_URL = "no_base_url"
REASON_UNSUPPORTED_TYPE = "unsupported_type"
REASON_MODALITY_NOT_SERVED = "modality_not_served"
REASON_PROVIDER_HAS_MODELS = "provider_has_models"
REASON_LAST_ENABLED_KEY = "last_enabled_key"
# Modalities whose calls this build serves (image / video follow in a later batch).
SERVED_MODALITIES: frozenset[str] = frozenset(
    {MODALITY_LLM, MODALITY_VOICE, MODALITY_IMAGE, MODALITY_VIDEO}
)
_PRIMARY_PRICE_FIELDS: dict[str, tuple[str, ...]] = {
    "per_token": ("price_per_million_input_tokens", "price_per_million_output_tokens"),
    "per_image": ("price_per_image",),
    "per_second": ("price_per_second",),
    "per_request": ("price_per_request",),
}
_PER_IMAGE_FALLBACK = "fallback_price_per_image"


@dataclass(frozen=True, slots=True)
class ResourceContext:
    """Everything a resource view needs besides the entry itself."""

    config: LiteConfig
    revision: str
    broker: CredentialBroker
    trust: TrustStore
    results: TestResults


# ----- views -----


def _overlay(
    state: str, last_error: dict[str, Any] | None, outcome: TestOutcome | None
) -> tuple[str, dict[str, Any] | None]:
    """A failed last test turns an otherwise fine resource into ``error`` (contract §2.1).

    A test refused for ``ORIGIN_NOT_TRUSTED`` is not overlaid: trust is computed
    live (``pending_trust`` above), so once the user confirms the address the
    stale refusal must not keep the resource red until the next test.
    """
    if (
        outcome is not None
        and not outcome.ok
        and state == PROVIDER_STATUS_OK
        and (outcome.error or {}).get("category") != ORIGIN_NOT_TRUSTED
    ):
        return PROVIDER_STATUS_ERROR, outcome.error
    return state, last_error


def provider_config_view(provider: LiteProviderEntry) -> dict[str, Any]:
    """The provider's ``config`` with defaults filled in (contract §2.1)."""
    view: dict[str, Any] = {
        "base_url": effective_base_url(provider),
        "auth_style": provider.auth_style,
    }
    if provider.timeout_seconds is not None:
        view["timeout_seconds"] = provider.timeout_seconds
    return view


def provider_view(provider: LiteProviderEntry, ctx: ResourceContext) -> dict[str, Any]:
    state, last_error = provider_status(provider, ctx.broker, ctx.trust)
    outcome = ctx.results.provider(provider.id)
    state, last_error = _overlay(state, last_error, outcome)
    models = [model for model in ctx.config.models if model.provider == provider.id]
    return {
        "id": provider.id,
        "type": provider.type,
        "name": provider.name,
        "enabled": provider.enabled,
        "preset": provider.preset,
        "connection": provider.connection,
        "status": state,
        "last_error": last_error,
        "last_tested_at": outcome.tested_at_text if outcome is not None else None,
        "key_count": len(provider.keys),
        "enabled_key_count": sum(1 for key in provider.keys if key.enabled),
        "model_count": len(models),
        "config": provider_config_view(provider),
        "effective_base_url": effective_base_url(provider),
        "effective_origin": effective_origin(provider),
        # Origins the host shows and confirms (12-07 desktop addendum); [] when none.
        "effective_origins": list(effective_origins(provider)),
        "revision": ctx.revision,
    }


def key_view(
    provider: LiteProviderEntry, key: LiteKeyEntry, ctx: ResourceContext
) -> dict[str, Any]:
    """Contract §3.1 plus Me's ``pending_trust`` / ``SECRET_MISSING`` states."""
    has_secret = ctx.broker.has(key.key_ref)
    origin = effective_origin(provider)
    state: str
    last_error: dict[str, Any] | None = None
    if not key.enabled:
        state = PROVIDER_STATUS_DISABLED
    elif not has_secret:
        state = PROVIDER_STATUS_ERROR
        last_error = {
            "category": KEY_ERROR_SECRET_MISSING,
            "message": "the secret is neither in the keychain nor injected",
        }
    elif origin is None or not ctx.trust.is_trusted(key.key_ref, origin):
        state = PROVIDER_STATUS_PENDING_TRUST
        last_error = {
            "category": ORIGIN_NOT_TRUSTED,
            "key_ref": key.key_ref,
            "origin": origin,
            "message": f"key {key.key_ref} is not approved for {origin or 'its base_url'}",
        }
    else:
        state = PROVIDER_STATUS_OK
    outcome = ctx.results.key(provider.id, key.key_ref)
    state, last_error = _overlay(state, last_error, outcome)
    return {
        "key_ref": key.key_ref,
        "provider_id": provider.id,
        "priority": key.priority,
        "enabled": key.enabled,
        "secret": {"set": has_secret},
        "status": state,
        "last_error": last_error,
        "last_tested_at": outcome.tested_at_text if outcome is not None else None,
        "revision": ctx.revision,
    }


def pricing_view(pricing: LiteModelPricing | None) -> dict[str, Any] | None:
    if pricing is None:
        return None
    view: dict[str, Any] = {"pricing_mode": pricing.pricing_mode, "currency": pricing.currency}
    for name, amount in pricing.prices.items():
        view[name] = str(amount)
    if pricing.dimension_multipliers:
        view["dimension_multipliers"] = dict(pricing.dimension_multipliers)
    if pricing.pricing_table:
        view["pricing_table"] = [dict(row) for row in pricing.pricing_table]
    if pricing.context_gradient is not None:
        view["context_gradient"] = dict(pricing.context_gradient)
    if pricing.time_bands is not None:
        view["time_bands"] = dict(pricing.time_bands)
    if pricing.note is not None:
        view["note"] = pricing.note
    return view


def is_priced(pricing: LiteModelPricing | None) -> bool:
    """Main unit prices present (per_token: input and output), or a tier table."""
    if pricing is None:
        return False
    if pricing.pricing_table:
        return True
    required = _PRIMARY_PRICE_FIELDS.get(pricing.pricing_mode, ())
    if pricing.pricing_mode == "per_image" and _PER_IMAGE_FALLBACK in pricing.prices:
        return True
    return bool(required) and all(name in pricing.prices for name in required)


def unavailable_reason(model: LiteModelEntry, ctx: ResourceContext) -> str | None:
    """Why the model cannot be called now (``None``: callable). Config-only (contract §4.1)."""
    if not model.enabled:
        return REASON_MODEL_DISABLED
    provider = ctx.config.provider(model.provider)
    if provider is None or not provider.enabled:
        return REASON_PROVIDER_DISABLED
    if model.modality not in SERVED_MODALITIES:
        return REASON_MODALITY_NOT_SERVED
    if not type_serves_modality(provider.type, model.modality):
        return REASON_UNSUPPORTED_TYPE
    if effective_origin(provider) is None:
        return REASON_NO_BASE_URL
    state, _ = provider_status(provider, ctx.broker, ctx.trust)
    if state == PROVIDER_STATUS_PENDING_TRUST:
        return REASON_PENDING_TRUST
    if state == PROVIDER_STATUS_ERROR:
        return REASON_NO_ENABLED_KEY
    return None


def model_view(model: LiteModelEntry, ctx: ResourceContext) -> dict[str, Any]:
    provider = ctx.config.provider(model.provider)
    reason = unavailable_reason(model, ctx)
    llm_provider = provider if provider is not None and model.modality == MODALITY_LLM else None
    max_output, max_output_source = (
        resolved_max_output_tokens(llm_provider.type, model.config)
        if llm_provider is not None
        else (None, None)
    )
    efforts = (
        model_thinking_efforts(llm_provider, model.config) if llm_provider is not None else None
    )
    return {
        "model_id": model.model_id,
        "display_name": model.display_name or model.model_id,
        "description": model.description,
        "modality": model.modality,
        "provider_id": model.provider,
        "provider_type": provider.type if provider is not None else None,
        "enabled": model.enabled,
        "callable": reason is None,
        "unavailable_reason": reason,
        "priced": is_priced(model.pricing),
        "config": dict(model.config),
        # Read-only: what a call without a caller value sends, and why (P-040).
        "effective_max_output_tokens": max_output,
        "max_output_tokens_source": max_output_source,
        # Read-only: the entry's own menu, else the connection-level levels a
        # thinking model inherits (P-040); null when there is none.
        "effective_thinking_efforts": efforts or None,
        "pricing": pricing_view(model.pricing),
        "revision": ctx.revision,
    }


# ----- errors -----


def not_found(kind: str, ident: str) -> LiteHttpError:
    return LiteHttpError(404, MODEL_CONFIG_NOT_FOUND, f"{kind} '{ident}' does not exist")


def invalid(path: str, message: str, rule: str) -> LiteHttpError:
    return LiteHttpError(
        422,
        MODEL_CONFIG_INVALID,
        message,
        {"errors": [{"path": path, "message": message, "rule": rule}]},
    )


def conflict(path: str, message: str) -> LiteHttpError:
    return LiteHttpError(
        409,
        MODEL_CONFIG_CONFLICT,
        message,
        {"errors": [{"path": path, "message": message, "rule": "conflict"}]},
    )


def in_use(reason: str, message: str, model_count: int) -> LiteHttpError:
    return LiteHttpError(
        409, CREDENTIAL_IN_USE, message, {"reason": reason, "model_count": model_count}
    )


@dataclass(slots=True)
class PointerMap:
    """File pointer prefix -> request-body pointer prefix, first match wins.

    Filled by the edit while it runs (the indexes are only known then). An
    issue outside every prefix belongs to another part of the file and keeps
    its file pointer, flagged ``in_file``.
    """

    prefixes: list[tuple[str, str]] = field(default_factory=list)
    renames: dict[str, str] = field(default_factory=dict)

    def add(self, file_prefix: str, body_prefix: str) -> None:
        self.prefixes.append((file_prefix, body_prefix))

    def translate(self, issue: ConfigIssue) -> dict[str, Any]:
        item = issue.to_dict()
        for file_prefix, body_prefix in self.prefixes:
            if issue.path == file_prefix or issue.path.startswith(file_prefix + "/"):
                rest = issue.path[len(file_prefix) :]
                head, _, tail = rest.lstrip("/").partition("/")
                if head in self.renames:
                    rest = "/" + self.renames[head] + ("/" + tail if tail else "")
                item["path"] = body_prefix + rest
                item["file_path"] = issue.path
                return item
        item["in_file"] = True
        return item


def translated_issues(issues: list[ConfigIssue], pointers: PointerMap) -> list[dict[str, Any]]:
    return [pointers.translate(issue) for issue in issues]


# ----- document edits -----

DocumentEdit = Callable[[dict[str, Any]], None]


def items_of(document: dict[str, Any], key: str, *, create: bool = False) -> list[Any]:
    """The top-level list ``key``; refuse a non-list.

    :param create: put an empty list into the document when absent (writers);
        readers get a detached empty list so the file is not touched.
    """
    value = document.get(key)
    if value is None:
        value = []
        if create:
            document[key] = value
    if not isinstance(value, list):
        raise invalid(
            f"/{key}", f"'{key}' in config.yaml is not a list; fix the file first", "type"
        )
    return value


def find_provider(document: dict[str, Any], provider_id: str) -> tuple[int, dict[str, Any]]:
    for index, item in enumerate(items_of(document, "providers")):
        if isinstance(item, dict) and item.get("id") == provider_id:
            return index, item
    raise not_found("provider", provider_id)


def find_model(document: dict[str, Any], model_id: str) -> tuple[int, dict[str, Any]]:
    for index, item in enumerate(items_of(document, "models")):
        if isinstance(item, dict) and item.get("model_id") == model_id:
            return index, item
    raise not_found("model", model_id)


def key_items(provider: dict[str, Any], path: str, *, create: bool = False) -> list[Any]:
    keys = provider.get("keys")
    if keys is None:
        keys = []
        if create:
            provider["keys"] = keys
    if not isinstance(keys, list):
        raise invalid(path, "'keys' in config.yaml is not a list; fix the file first", "type")
    return keys


def find_key(provider: dict[str, Any], key_ref: str, path: str) -> tuple[int, dict[str, Any]]:
    for index, item in enumerate(key_items(provider, path)):
        if isinstance(item, dict) and item.get("key_ref") == key_ref:
            return index, item
    raise not_found("key", key_ref)


def merge_mapping(target: dict[str, Any], key: str, patch: dict[str, Any]) -> None:
    """Whole-object merge (contract §2.2): listed keys change, ``None`` removes, others stay."""
    current = target.get(key)
    merged: dict[str, Any] = dict(current) if isinstance(current, dict) else {}
    for name, value in patch.items():
        if value is None:
            merged.pop(name, None)
        else:
            merged[name] = value
    if merged:
        target[key] = merged
    else:
        target.pop(key, None)


def set_optional(target: dict[str, Any], key: str, value: Any) -> None:
    """Set, or remove on ``None`` (optional scalar fields such as ``display_name``)."""
    if value is None:
        target.pop(key, None)
    else:
        target[key] = value


def enabled_models_of(document: dict[str, Any], provider_id: str) -> int:
    return sum(
        1
        for item in items_of(document, "models")
        if isinstance(item, dict)
        and item.get("provider") == provider_id
        and item.get("enabled", True) is not False
    )


def models_of(document: dict[str, Any], provider_id: str) -> int:
    return sum(
        1
        for item in items_of(document, "models")
        if isinstance(item, dict) and item.get("provider") == provider_id
    )


__all__ = [
    "DocumentEdit",
    "PointerMap",
    "REASON_LAST_ENABLED_KEY",
    "REASON_PROVIDER_HAS_MODELS",
    "ResourceContext",
    "SERVED_MODALITIES",
    "conflict",
    "enabled_models_of",
    "find_key",
    "find_model",
    "find_provider",
    "in_use",
    "invalid",
    "is_priced",
    "items_of",
    "key_items",
    "key_view",
    "merge_mapping",
    "model_view",
    "models_of",
    "not_found",
    "pricing_view",
    "provider_config_view",
    "provider_view",
    "set_optional",
    "translated_issues",
    "unavailable_reason",
]
