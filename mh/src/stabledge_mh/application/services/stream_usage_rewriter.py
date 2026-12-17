"""Rewrite SSE usage fields to expose only user-side token counts.

The Messages / Responses SSE stream carries raw ``actual_tokens`` from
the upstream provider.  If forwarded as-is, a downstream consumer who
reverse-engineers the gateway URL can compare the raw usage with the
pricing ``user_usage`` to infer the billing multiplier and markup
strategy.  This module provides a single pure function that rewrites
every token field inside SSE ``usage`` dicts to the user-facing value
(``ceil(actual × multiplier)``), making the multiplier unrecoverable
from the stream alone.

The rewriter is deliberately stateless and side-effect-free so that
the application services only need one extra import + one inline call
per yielded SSE payload.
"""

from __future__ import annotations

import json
import math
from collections.abc import Mapping
from decimal import Decimal
from typing import Any

from stabledge_mh.services.cache_usage import (
    USAGE_KEY_CACHE_CREATION_SPLIT,
    cache_creation_1h_from_payload,
    cache_creation_split_object,
)
from stabledge_mh.services.text_pricing_keys import (
    USER_USAGE_KEY_CACHE_CREATION_INPUT_TOKENS,
    USER_USAGE_KEYS,
)

_ONE = Decimal("1")

# Token fields rewritten inside ``usage`` dicts.  Superset of the 5
# pricing axes (from ``USER_USAGE_KEYS``) plus the aggregate
# ``total_tokens`` which Anthropic SSE events also carry.
_REWRITABLE_TOKEN_FIELDS: tuple[str, ...] = USER_USAGE_KEYS + ("total_tokens",)

# SSE ``type`` values whose JSON payload may contain a ``usage`` dict
# that should be rewritten.
_USAGE_BEARING_EVENT_TYPES: frozenset[str] = frozenset({"message_start", "message_delta"})


def rewrite_sse_usage(payload_json: str, multiplier: Decimal) -> str:
    """Return *payload_json* with every token field in ``usage`` scaled.

    * ``message_start`` → rewrites ``message.usage``
    * ``message_delta`` → rewrites top-level ``usage``

    When *multiplier* equals 1 the original string is returned
    unchanged (fast path — no JSON parse overhead).
    """
    if multiplier == _ONE:
        return payload_json

    try:
        obj = json.loads(payload_json)
    except (json.JSONDecodeError, TypeError):
        return payload_json

    if not isinstance(obj, dict):
        return payload_json

    event_type = obj.get("type")
    if event_type not in _USAGE_BEARING_EVENT_TYPES:
        return payload_json

    mutated = False

    if event_type == "message_start":
        message = obj.get("message")
        if isinstance(message, dict):
            usage = message.get("usage")
            if isinstance(usage, dict):
                mutated = _scale_usage_fields(usage, multiplier)
    elif event_type == "message_delta":
        usage = obj.get("usage")
        if isinstance(usage, dict):
            mutated = _scale_usage_fields(usage, multiplier)

    if not mutated:
        return payload_json

    return json.dumps(obj, ensure_ascii=False)


def _scale_usage_fields(usage: dict[str, Any], multiplier: Decimal) -> bool:
    """Scale recognised token fields in-place; return whether any changed.

    Any key outside the canonical token set (vendor aliases such as
    ``prompt_tokens`` / ``cached_tokens``, nested ``*_tokens_details``,
    ``service_tier`` …) is dropped whenever a scaling happens: those values
    are *raw* provider counts, and leaving them next to the scaled canonical
    fields would hand the multiplier to any downstream reader in one division.

    The one nested object kept is the cache-write split ``cache_creation``:
    it is rebuilt from the scaled total and the scaled 1h part, so
    5m + 1h still equals ``cache_creation_input_tokens``. Without a total on
    the same frame it is dropped like any other raw value.
    """
    one_hour = (
        cache_creation_1h_from_payload(usage)
        if isinstance(usage.get(USAGE_KEY_CACHE_CREATION_SPLIT), Mapping)
        else None
    )
    changed = False
    for key in _REWRITABLE_TOKEN_FIELDS:
        raw = usage.get(key)
        if raw is None or not isinstance(raw, (int, float)):
            continue
        usage[key] = math.ceil(raw * float(multiplier))
        changed = True
    if changed:
        for key in [k for k in usage if k not in _REWRITABLE_TOKEN_FIELDS]:
            usage.pop(key, None)
        total = usage.get(USER_USAGE_KEY_CACHE_CREATION_INPUT_TOKENS)
        if one_hour is not None and isinstance(total, int):
            usage[USAGE_KEY_CACHE_CREATION_SPLIT] = cache_creation_split_object(
                total, math.ceil(one_hour * float(multiplier))
            )
    return changed
