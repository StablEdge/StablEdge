from collections.abc import Iterable
from typing import Protocol

from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.models.provider_credential import ProviderCredential


class ProviderApiKeyRepository(Protocol):
    async def get_active_keys(
        self,
        provider: ProviderEnum,
        runtime: str | None = None,
        runtime_filter: bool = False,
    ) -> list[ProviderCredential]:
        """
        Load active API credentials for a provider, ordered for failover.

        Migration 023 added a nullable ``runtime`` column so the same
        provider may host several disjoint key pools (vendor official,
        reverse proxy, Azure OpenAI, ...). Callers express which
        pool they want via two parameters that together encode the
        three meaningful filter shapes:

        * ``runtime_filter=False`` (the default) keeps the legacy
          behaviour and returns every active row regardless of
          ``runtime``. New code SHOULD NOT use this branch; it exists
          purely so unrelated callers (admin listings, smoke tests)
          continue to compile.
        * ``runtime_filter=True`` and ``runtime is None`` selects only
          rows whose ``runtime IS NULL``. This is the strict legacy
          pool serving ``model_config.runtime IS NULL`` traffic.
        * ``runtime_filter=True`` and ``runtime`` is a non-empty string
          selects only rows whose ``runtime`` equals that value.

        :param provider: logical provider to filter keys by.
        :param runtime: runtime discriminator to restrict the pool to;
            interpreted only when ``runtime_filter`` is ``True``.
        :param runtime_filter: when ``True`` apply strict
            ``runtime``-based filtering as described above.
        :return: ordered credentials (priority ascending) for iterative
            retry. May be empty - the selector above handles the
            "no keys" surface error.
        """
        ...

    async def list_active_scopes(
        self,
        scopes: Iterable[tuple[ProviderEnum, str | None]],
    ) -> set[tuple[str, str | None]]:
        """Batch-return provider/runtime scopes with at least one active key."""
        ...
