"""One model as a config snapshot makes it callable (core section §3.5).

``GET /v1/config/effective/models/{model_id}`` and the component's per-call
attempt cap read the same functions, so the number a caller reads from the
view is the number the call is held to.

``max_upstream_attempts`` is the most upstream HTTP requests one non-streaming
``MeCore.messages`` call of the model can send: key switches, the single
``max_tokens`` resend and the adapter's own resends included
(``app.services.upstream_attempt_limits.max_upstream_sends_per_call``). It is
``None`` when the adapter on the call's path declares nothing or no
credential can be handed out.
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.application.services.messages_application_service import (
    MessagesAdapterRouter,
    non_stream_messages_adapter,
)
from stabledge_mh.lite.config_model import LiteConfig, LiteModelEntry, LiteProviderEntry
from stabledge_mh.lite.config_resources import pricing_view
from stabledge_mh.lite.config_store import ConfigSnapshot
from stabledge_mh.lite.constants import MODALITY_LLM
from stabledge_mh.lite.registry import effective_base_url, effective_origin, model_record_from_config
from stabledge_mh.lite.routes_misc import public_model_capabilities
from stabledge_mh.providers.llm.upstream_sends import declared_sends_per_attempt
from stabledge_mh.services.upstream_attempt_limits import max_upstream_sends_per_call


def credential_slots(provider: LiteProviderEntry) -> int:
    """Credentials a call can be handed: the enabled keys, or one for a keyless endpoint.

    The resolver may hand out fewer (a key without a secret or an untrusted
    origin is held back), never more.
    """
    if not provider.needs_key:
        return 1
    return sum(1 for key in provider.keys if key.enabled)


def model_max_upstream_attempts(
    config: LiteConfig, model_id: str, router: MessagesAdapterRouter | None
) -> int | None:
    """The per-call upstream request bound of ``model_id`` under ``config`` (see module doc)."""
    model = config.model(model_id)
    if model is None or model.modality != MODALITY_LLM or router is None:
        return None
    provider = config.provider(model.provider)
    record = model_record_from_config(config, model_id)
    if provider is None or record is None:
        return None
    adapter = non_stream_messages_adapter(router, record.provider, record.runtime)
    return max_upstream_sends_per_call(
        credential_slots(provider), declared_sends_per_attempt(adapter)
    )


def _context_window(model: LiteModelEntry) -> int | None:
    value = model.config.get("context_window")
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        return None
    return value


def _provider_view(provider: LiteProviderEntry | None) -> dict[str, Any] | None:
    if provider is None:
        return None
    return {
        "id": provider.id,
        "type": provider.type,
        "effective_base_url": effective_base_url(provider),
        "effective_origin": effective_origin(provider),
    }


def _key_refs(provider: LiteProviderEntry | None) -> list[dict[str, Any]]:
    """Enabled keys by the priority written in the file (not the order a call uses)."""
    if provider is None:
        return []
    enabled = [key for key in provider.keys if key.enabled]
    return [
        {"key_ref": key.key_ref, "priority": key.priority}
        for key in sorted(enabled, key=lambda key: key.priority)
    ]


def effective_model_view(
    snapshot: ConfigSnapshot, model_id: str, router: MessagesAdapterRouter | None
) -> dict[str, Any] | None:
    """The view body for ``model_id`` in ``snapshot``; ``None`` when the model does not exist.

    Never carries a secret: keys are listed by ``key_ref`` only.
    """
    config = snapshot.config
    model = config.model(model_id)
    if model is None:
        return None
    provider = config.provider(model.provider)
    record = model_record_from_config(config, model_id)
    # The cap a request's max_tokens is lowered to (``None``: not enforced).
    max_output = record.max_output_tokens if record is not None else None
    return {
        "active_revision": snapshot.active_revision,
        "model": {
            "id": model.model_id,
            "provider_model_name": model.config.get("provider_model_name"),
            # Same rule as the public model list.
            "display_name": model.display_name or model.model_id,
            "capabilities": public_model_capabilities(config, model),
            # Declared only: used to lower max_tokens, never to refuse a long input.
            "context_window": _context_window(model),
            "effective_max_output_tokens": max_output,
            "max_upstream_attempts": model_max_upstream_attempts(config, model_id, router),
        },
        "provider": _provider_view(provider),
        "pricing": pricing_view(model.pricing),
        "key_refs": _key_refs(provider),
    }


__all__ = ["credential_slots", "effective_model_view", "model_max_upstream_attempts"]
