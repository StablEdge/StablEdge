"""Where a call's prompt-cache declaration comes from.

The Messages service asks a :class:`PromptCacheScopeResolver` which
declaration applies to the model it is calling. The platform reads the
model's API pool (``api_pool.extra_config.prompt_cache``); Lite reads the
model's provider instance (``providers[].config.prompt_cache``), one
instance counting as one pool. Nothing here names a provider or a model.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Protocol

from stabledge_mh.services.prompt_cache_policy import (
    PromptCacheDeclaration,
    prompt_cache_declaration_or_none,
)

if TYPE_CHECKING:
    from stabledge_mh.repo.api_pool_repository import ApiPoolRepository


@dataclass(frozen=True, slots=True)
class PromptCacheScope:
    """Declaration for one call and the label of its scope (pool code / instance id) for logs."""

    declaration: PromptCacheDeclaration | None = None
    label: str | None = None


NO_PROMPT_CACHE_SCOPE = PromptCacheScope()


class PromptCacheScopeResolver(Protocol):
    async def scope_for(self, *, model_id: str, api_pool_uuid: str | None) -> PromptCacheScope:
        """Declaration that applies to ``model_id``; :data:`NO_PROMPT_CACHE_SCOPE` if none."""
        ...


class PoolPromptCacheScopeResolver:
    """Platform: the model's API pool; models outside a pool have no declaration."""

    def __init__(self, api_pool_repository: ApiPoolRepository | None) -> None:
        self._repo = api_pool_repository

    async def scope_for(self, *, model_id: str, api_pool_uuid: str | None) -> PromptCacheScope:
        if not api_pool_uuid or self._repo is None:
            return NO_PROMPT_CACHE_SCOPE
        pool = await self._repo.get_pool_by_uuid(api_pool_uuid)
        if pool is None:
            return NO_PROMPT_CACHE_SCOPE
        declaration = prompt_cache_declaration_or_none(pool.extra_config, pool_code=pool.pool_code)
        return PromptCacheScope(declaration=declaration, label=pool.pool_code)


__all__ = [
    "NO_PROMPT_CACHE_SCOPE",
    "PoolPromptCacheScopeResolver",
    "PromptCacheScope",
    "PromptCacheScopeResolver",
]
