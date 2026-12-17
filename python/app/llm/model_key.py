"""LLM model key validation shared by API, slots, engine, and proxy."""

from __future__ import annotations

INVALID_MODEL_KEY_MESSAGE = "model_key must be a non-empty concrete model key; 'auto' is not supported"


def require_concrete_model_key(value: object) -> str:
    """Return a normalized concrete model key or raise ``ValueError``."""
    if not isinstance(value, str):
        raise ValueError(INVALID_MODEL_KEY_MESSAGE)
    model_key = value.strip()
    if not model_key or model_key.lower() == "auto":
        raise ValueError(INVALID_MODEL_KEY_MESSAGE)
    return model_key
