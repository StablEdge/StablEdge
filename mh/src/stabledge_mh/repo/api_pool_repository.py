"""Repository protocol + value types for the dedicated API pool surface.

Covers the three tables introduced by migration 038 (``api_pool`` /
``api_pool_key`` / ``company_api_pool_assignment``). The protocol stays
framework-agnostic: the SQLAlchemy implementation lives in
:mod:`app.repo.impl.sqlalchemy_api_pool_repository` and the request
pipeline (selector + access guard) only depends on the read methods
declared here.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Protocol

from stabledge_mh.domain.models.provider_credential import ProviderCredential


@dataclass(slots=True)
class ApiPoolRecord:
    """Domain projection of one ``api_pool`` row."""

    id: int
    uuid: str
    pool_code: str
    provider: str
    runtime: str | None
    display_name: str | None
    status: str
    extra_config: dict[str, Any] = field(default_factory=dict)
    creator: str | None = None
    modifier: str | None = None
    gmt_create: datetime | None = None
    gmt_modified: datetime | None = None


@dataclass(slots=True)
class ApiPoolKeyRecord:
    """Admin-facing projection of one ``api_pool_key`` row.

    ``api_key_masked`` never carries the clear-text secret; the
    repository masks it on read so management pages cannot leak it.
    """

    id: int
    uuid: str
    pool_uuid: str
    key_id: str
    api_key_masked: str
    base_url: str | None
    auth_style: str | None
    priority: int
    status: str
    extra_config: dict[str, Any] = field(default_factory=dict)
    creator: str | None = None
    modifier: str | None = None
    gmt_create: datetime | None = None
    gmt_modified: datetime | None = None
    provider: str | None = None
    runtime: str | None = None


@dataclass(slots=True)
class CompanyApiPoolAssignmentRecord:
    """Domain projection of one ``company_api_pool_assignment`` row."""

    id: int
    uuid: str
    company_uuid: str
    pool_uuid: str
    status: str
    effective_from: datetime | None
    effective_to: datetime | None
    quota_config: dict[str, Any] = field(default_factory=dict)
    creator: str | None = None
    modifier: str | None = None
    gmt_create: datetime | None = None
    gmt_modified: datetime | None = None


@dataclass(slots=True)
class ApiPoolCallabilitySnapshot:
    pools: dict[str, ApiPoolRecord] = field(default_factory=dict)
    keys_by_pool: dict[str, list[ApiPoolKeyRecord]] = field(default_factory=dict)
    assignments_by_pool: dict[str, CompanyApiPoolAssignmentRecord] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class PoolModelPromptCachePrices:
    """Whether one model bound to a pool has both 1h cache-write prices."""

    model_id: str
    has_cost_price: bool
    has_sell_price: bool


@dataclass(slots=True)
class ApiPoolListFilters:
    """Filters for paginated pool administration queries."""

    provider: str | None = None
    status: str | None = None
    keyword: str | None = None


@dataclass(slots=True)
class ApiPoolUpsertCommand:
    """Insert/update payload for ``api_pool`` keyed by ``uuid``."""

    uuid: str
    pool_code: str
    provider: str
    runtime: str | None
    display_name: str | None
    status: str
    extra_config: dict[str, Any] = field(default_factory=dict)
    creator: str | None = None
    modifier: str | None = None


@dataclass(slots=True)
class ApiPoolKeyUpsertCommand:
    """Insert/update payload for ``api_pool_key`` keyed by ``uuid``."""

    uuid: str
    pool_uuid: str
    key_id: str
    api_key_ciphertext: str
    base_url: str | None
    auth_style: str | None
    priority: int
    status: str
    extra_config: dict[str, Any] = field(default_factory=dict)
    creator: str | None = None
    modifier: str | None = None
    provider: str | None = None
    runtime: str | None = None


@dataclass(slots=True)
class CompanyApiPoolAssignmentUpsertCommand:
    """Insert/update payload for ``company_api_pool_assignment`` keyed by ``uuid``."""

    uuid: str
    company_uuid: str
    pool_uuid: str
    status: str
    effective_from: datetime | None
    effective_to: datetime | None
    quota_config: dict[str, Any] = field(default_factory=dict)
    creator: str | None = None
    modifier: str | None = None


class ApiPoolRepository(Protocol):
    """Protocol for the dedicated API pool tables."""

    # -- api_pool -----------------------------------------------------
    async def get_pool_by_uuid(self, pool_uuid: str) -> ApiPoolRecord | None:
        """Return one pool by stable UUID, or ``None``."""
        ...

    async def find_pool_by_code(
        self, pool_code: str, *, exclude_uuid: str | None = None
    ) -> ApiPoolRecord | None:
        """Return a pool matching ``pool_code`` (any status), or ``None``."""
        ...

    async def list_pools(
        self, *, filters: ApiPoolListFilters, limit: int, offset: int
    ) -> tuple[list[ApiPoolRecord], int]:
        """Return a page of pools plus the total count."""
        ...

    async def get_pools_by_uuids(self, pool_uuids: set[str]) -> dict[str, ApiPoolRecord]:
        """Return a ``{uuid: pool}`` map for the given UUIDs (any status).

        Used by the public-models projection to attach a non-sensitive
        pool summary to every dedicated model in one batch read.
        """
        ...

    async def upsert_pool(self, command: ApiPoolUpsertCommand) -> ApiPoolRecord:
        """Insert or update a pool keyed by ``uuid``."""
        ...

    # -- api_pool_key -------------------------------------------------
    async def get_key_by_key_id(self, key_id: str) -> ApiPoolKeyRecord | None:
        """Return one (masked) key by global ``key_id``, or ``None``."""
        ...

    async def list_keys_by_pool(
        self, pool_uuid: str, *, include_inactive: bool
    ) -> list[ApiPoolKeyRecord]:
        """Return (masked) keys of a pool ordered by priority."""
        ...

    async def upsert_key(self, command: ApiPoolKeyUpsertCommand) -> ApiPoolKeyRecord:
        """Insert or update a key keyed by ``uuid``."""
        ...

    async def patch_key(self, key_id: str, fields: dict[str, Any]) -> ApiPoolKeyRecord:
        """Apply a partial column update to a key by ``key_id``.

        Only the keys present in ``fields`` are written, so a patch that
        omits ``api_key_ciphertext`` never overwrites the secret with a
        masked placeholder. Raises :class:`ApiPoolNotFoundError` when the
        ``key_id`` does not exist.
        """
        ...

    async def select_pool_credentials(self, pool_uuid: str) -> list[ProviderCredential]:
        """Return active credentials of a pool ordered for failover."""
        ...

    # -- company_api_pool_assignment ----------------------------------
    async def get_assignment(
        self, *, company_uuid: str, pool_uuid: str
    ) -> CompanyApiPoolAssignmentRecord | None:
        """Return the (company, pool) assignment row (any status), or ``None``."""
        ...

    async def list_assignments_by_pool(
        self, pool_uuid: str, *, include_inactive: bool
    ) -> list[CompanyApiPoolAssignmentRecord]:
        """Return assignments of a pool."""
        ...

    async def upsert_assignment(
        self, command: CompanyApiPoolAssignmentUpsertCommand
    ) -> CompanyApiPoolAssignmentRecord:
        """Insert or update an assignment keyed by ``uuid``."""
        ...

    async def list_active_pool_uuids_for_company(
        self, company_uuid: str, *, at_time: datetime
    ) -> set[str]:
        """Return pool UUIDs the company is actively assigned to.

        Filters to ``status='active'`` assignments whose effective
        window (``effective_from`` / ``effective_to``) contains
        ``at_time``; a NULL bound is treated as open-ended.
        """
        ...

    async def load_callability_snapshot(
        self,
        pool_uuids: set[str],
        *,
        company_uuid: str | None,
    ) -> ApiPoolCallabilitySnapshot:
        """Batch-load pools, keys and one company's assignments."""
        ...

    async def list_pool_model_prompt_cache_prices(
        self, pool_uuid: str
    ) -> list[PoolModelPromptCachePrices]:
        """Active ``model_config`` rows bound to the pool, with their 1h price presence.

        Cost side: ``cost_token_pricing.prices.cache_creation_1h_input_tokens``
        is set. Sell side: the bound ``pricing`` row has
        ``price_per_million_cache_creation_1h_input_tokens``.
        """
        ...
