"""Usage semantics that depend on the upstream wire protocol.

OpenAI Chat Completions and Responses report total prompt/input tokens with
cached tokens included. Anthropic Messages reports ordinary input, cache
creation, and cache reads as independent axes.
"""

from __future__ import annotations

from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.services.cache_capability import resolve_cache_capability


def messages_input_tokens_include_cache(provider: ProviderEnum) -> bool:
    """Return the input-token semantics for a ``/v1/messages`` route."""

    return resolve_cache_capability(provider).input_tokens_include_cache


__all__ = ["messages_input_tokens_include_cache"]
