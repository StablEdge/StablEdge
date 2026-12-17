"""Normalize provider-specific reasoning (thinking) token usage fields.

Sibling of :mod:`app.services.cache_usage`: adapters call
:func:`merge_reasoning_usage` when flattening an upstream usage block so the
canonical ``reasoning_tokens`` axis reaches the usage row. The key lists match
``text_pricing_calculator._usage_reasoning_tokens`` (same aliases, same
top-level-then-details order).
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

REASONING_TOKEN_KEYS: tuple[str, ...] = ("reasoning_tokens", "thinking_tokens", "thoughts_tokens")
REASONING_DETAIL_PARENT_KEYS: tuple[str, ...] = (
    "output_tokens_details",
    "completion_tokens_details",
)
USAGE_KEY_REASONING_TOKENS = "reasoning_tokens"


def _as_int(value: Any) -> int:
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError):
        return 0


def reasoning_tokens_from_payload(payload: Mapping[str, Any]) -> int:
    """Return the reasoning token count from a provider usage object (0 if absent)."""

    for key in REASONING_TOKEN_KEYS:
        if payload.get(key) is not None:
            return _as_int(payload.get(key))
    for parent_key in REASONING_DETAIL_PARENT_KEYS:
        details = payload.get(parent_key)
        if not isinstance(details, Mapping):
            continue
        for key in REASONING_TOKEN_KEYS:
            if details.get(key) is not None:
                return _as_int(details.get(key))
    return 0


def merge_reasoning_usage(target: dict[str, Any], payload: Mapping[str, Any]) -> None:
    """Merge the canonical ``reasoning_tokens`` axis into a flattened usage mapping."""

    value = reasoning_tokens_from_payload(payload)
    if value or USAGE_KEY_REASONING_TOKENS in target:
        target[USAGE_KEY_REASONING_TOKENS] = max(
            _as_int(target.get(USAGE_KEY_REASONING_TOKENS)), value
        )


__all__ = [
    "REASONING_DETAIL_PARENT_KEYS",
    "REASONING_TOKEN_KEYS",
    "USAGE_KEY_REASONING_TOKENS",
    "merge_reasoning_usage",
    "reasoning_tokens_from_payload",
]
