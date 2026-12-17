"""Normalize provider-specific prompt-cache usage fields."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final

# The cache-write total split by duration. Upstreams that report it
# send ``usage.cache_creation = {ephemeral_5m_input_tokens, ephemeral_1h_input_tokens}``
# next to the total; MH carries only the 1h part as a flat key (the 5m part
# is the total minus it) and renders the same object back to callers.
USAGE_KEY_CACHE_CREATION_1H: Final[str] = "cache_creation_1h_input_tokens"
USAGE_KEY_CACHE_CREATION_SPLIT: Final[str] = "cache_creation"
SPLIT_KEY_EPHEMERAL_5M: Final[str] = "ephemeral_5m_input_tokens"
SPLIT_KEY_EPHEMERAL_1H: Final[str] = "ephemeral_1h_input_tokens"
# Flag in a normalised usage mapping: 1 when the upstream usage carried
# any known cache field (even 0), 0 when it carried none. Absent means the path
# could not tell (readers fall back to "a positive cache count proves it").
USAGE_KEY_CACHE_REPORTED: Final[str] = "cache_reported"

_CACHE_READ_KEYS: Final[tuple[str, ...]] = (
    "cache_read_input_tokens",
    "cached_input_tokens",
    "cached_tokens",
    "prompt_cache_hit_tokens",
)
_CACHE_READ_NESTED: Final[tuple[tuple[str, str], ...]] = (
    ("prompt_tokens_details", "cached_tokens"),
    ("input_tokens_details", "cached_tokens"),
)
_CACHE_CREATION_KEYS: Final[tuple[str, ...]] = (
    "cache_creation_input_tokens",
    "cache_write_input_tokens",
    "cache_write_tokens",
)
_CACHE_CREATION_NESTED: Final[tuple[tuple[str, str], ...]] = (
    ("input_tokens_details", "cache_creation_tokens"),
    ("input_tokens_details", "cache_creation_input_tokens"),
    ("input_tokens_details", "cache_write_tokens"),
)


def _as_int(value: Any) -> int:
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError):
        return 0


def _nested(mapping: Mapping[str, Any], parent: str, key: str) -> int:
    value = mapping.get(parent)
    if not isinstance(value, Mapping):
        return 0
    return _as_int(value.get(key))


def cache_usage_from_payload(payload: Mapping[str, Any]) -> dict[str, int]:
    """Return canonical cache read/creation axes from a provider usage object."""

    cache_read = 0
    for key in _CACHE_READ_KEYS:
        cache_read = _as_int(payload.get(key))
        if cache_read:
            break
    for parent, key in _CACHE_READ_NESTED:
        if cache_read:
            break
        cache_read = _nested(payload, parent, key)

    cache_creation = 0
    for key in _CACHE_CREATION_KEYS:
        cache_creation = _as_int(payload.get(key))
        if cache_creation:
            break
    for parent, key in _CACHE_CREATION_NESTED:
        if cache_creation:
            break
        cache_creation = _nested(payload, parent, key)

    return {
        "cache_read_input_tokens": cache_read,
        "cache_creation_input_tokens": cache_creation,
    }


def cache_fields_reported(payload: Mapping[str, Any] | None) -> bool:
    """Whether an upstream usage object carries any known cache field.

    A field counts when it is present and not ``null``, whatever its value:
    ``cached_tokens: 0`` means the upstream reported a miss, while a missing
    field means it said nothing about the cache. Same keys as
    :func:`cache_usage_from_payload`, plus the ``cache_creation`` split object.
    """

    if not isinstance(payload, Mapping):
        return False
    for key in (*_CACHE_READ_KEYS, *_CACHE_CREATION_KEYS):
        if payload.get(key) is not None:
            return True
    if isinstance(payload.get(USAGE_KEY_CACHE_CREATION_SPLIT), Mapping):
        return True
    for parent, key in (*_CACHE_READ_NESTED, *_CACHE_CREATION_NESTED):
        details = payload.get(parent)
        if isinstance(details, Mapping) and details.get(key) is not None:
            return True
    return False


def cache_creation_1h_from_payload(payload: Mapping[str, Any]) -> int | None:
    """1h part of the cache-write total, or ``None`` when the payload has no split.

    Reads the flat MH key first (already-normalised usage), then the
    upstream ``cache_creation`` object. ``None`` means the upstream gave
    only the total; billing then prices all of it at the cache-write price.
    """

    if payload.get(USAGE_KEY_CACHE_CREATION_1H) is not None:
        return _as_int(payload.get(USAGE_KEY_CACHE_CREATION_1H))
    split = payload.get(USAGE_KEY_CACHE_CREATION_SPLIT)
    if not isinstance(split, Mapping):
        return None
    return _as_int(split.get(SPLIT_KEY_EPHEMERAL_1H))


def cache_creation_split_object(total: Any, one_hour: Any) -> dict[str, int]:
    """Wire object ``{ephemeral_5m_input_tokens, ephemeral_1h_input_tokens}``.

    The 1h part is clamped to the total; the 5m part is the rest, so the
    two always add up to ``cache_creation_input_tokens``.
    """

    total_tokens = _as_int(total)
    one_hour_tokens = min(_as_int(one_hour), total_tokens)
    return {
        SPLIT_KEY_EPHEMERAL_5M: total_tokens - one_hour_tokens,
        SPLIT_KEY_EPHEMERAL_1H: one_hour_tokens,
    }


def merge_cache_usage(
    target: dict[str, Any],
    payload: Mapping[str, Any],
) -> None:
    """Merge canonical cache axes into an existing normalized usage mapping."""

    cache_usage = cache_usage_from_payload(payload)
    for key, value in cache_usage.items():
        if value or key in target:
            target[key] = max(_as_int(target.get(key)), value)


__all__ = [
    "SPLIT_KEY_EPHEMERAL_1H",
    "SPLIT_KEY_EPHEMERAL_5M",
    "USAGE_KEY_CACHE_CREATION_1H",
    "USAGE_KEY_CACHE_CREATION_SPLIT",
    "USAGE_KEY_CACHE_REPORTED",
    "cache_creation_1h_from_payload",
    "cache_creation_split_object",
    "cache_fields_reported",
    "cache_usage_from_payload",
    "merge_cache_usage",
]
