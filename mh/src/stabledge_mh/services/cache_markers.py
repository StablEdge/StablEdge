"""Prompt-cache marker inspection without logging prompt content."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any


def count_cache_control_markers(value: Any) -> int:
    """Count nested ``cache_control`` fields in system/messages payloads."""

    if isinstance(value, Mapping):
        count = 1 if value.get("cache_control") is not None else 0
        return count + sum(
            count_cache_control_markers(item)
            for key, item in value.items()
            if key != "cache_control"
        )
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes, bytearray)):
        return sum(count_cache_control_markers(item) for item in value)
    return 0


__all__ = ["count_cache_control_markers"]
