"""Prompt-cache durations per provider instance (Lite side).

``providers[].config.prompt_cache`` has the platform pool's shape
(``{"ttls": ["5m", "1h"], "default": "5m"}``); one provider instance counts as
one pool. The config loader validates it strictly, so the lenient read here
only guards against a file the loader did not check.
"""

from __future__ import annotations

from stabledge_mh.lite.config_model import LiteConfig, LiteProviderEntry
from stabledge_mh.lite.config_store import ConfigStore
from stabledge_mh.services.prompt_cache_policy import (
    PromptCacheDeclaration,
    prompt_cache_declaration_or_none,
)
from stabledge_mh.services.prompt_cache_scope import NO_PROMPT_CACHE_SCOPE, PromptCacheScope


def provider_prompt_cache(provider: LiteProviderEntry | None) -> PromptCacheDeclaration | None:
    """The instance's declaration, or ``None`` (default duration only)."""
    if provider is None:
        return None
    return prompt_cache_declaration_or_none(provider.config, pool_code=provider.id)


def model_prompt_cache_scope(config: LiteConfig, model_id: str) -> PromptCacheScope:
    model = config.model(model_id)
    if model is None:
        return NO_PROMPT_CACHE_SCOPE
    provider = config.provider(model.provider)
    if provider is None:
        return NO_PROMPT_CACHE_SCOPE
    return PromptCacheScope(declaration=provider_prompt_cache(provider), label=provider.id)


class LitePromptCacheScopeResolver:
    """:class:`~app.services.prompt_cache_scope.PromptCacheScopeResolver` over the config file."""

    def __init__(self, store: ConfigStore) -> None:
        self._store = store

    async def scope_for(self, *, model_id: str, api_pool_uuid: str | None) -> PromptCacheScope:
        return model_prompt_cache_scope(self._store.current, model_id)


__all__ = [
    "LitePromptCacheScopeResolver",
    "model_prompt_cache_scope",
    "provider_prompt_cache",
]
