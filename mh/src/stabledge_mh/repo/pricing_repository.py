"""Repository protocol for the ``pricing`` table.

The ``pricing`` row encodes user-side billing rules (``per_token`` /
``per_image`` / ``per_second`` / ``per_request``) shared across the
``llm`` / ``image`` / ``video`` / ``audio`` capability domains. The
runtime read-path looks up the row referenced by
``multimedia_models.pricing_id`` (or by ``(domain, plan_code,
company_uuid)`` for direct selection) and converts it into a
:class:`PricingRecord` that the pricing calculator consumes.

A second ``upsert`` method backs the dev-only SQL-config management API so
operators can edit rows from the local management HTML page without going
through psql or Alembic.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal
from typing import Any, Protocol


@dataclass(slots=True)
class PricingRecord:
    """Domain projection of one ``pricing`` row.

    Numeric fields are kept as :class:`Decimal` to avoid float drift
    when the calculator multiplies token counts / image counts by the
    price; converting to :class:`float` before that multiplication
    silently introduces rounding errors at the decimal amount level.

    :ivar id: BIGSERIAL identifier (used by ``multimedia_models.pricing_id``).
    :ivar uuid: stable UUID; surfaces in audit snapshots.
    :ivar domain: ``llm`` / ``image`` / ``video`` / ``audio``.
    :ivar plan_code: free-form stable plan slug / business key.
    :ivar plan_name: human-readable display name for admin consoles.
    :ivar company_uuid: when present, this rule applies only to that
        company. ``None`` is the global default.
    :ivar pricing_mode: ``per_token`` / ``per_image`` / ``per_second`` /
        ``per_request``; the calculator dispatches on this value.
    :ivar dimension_multipliers: optional ``{"size": {...}, "quality":
        {...}}`` map used by ``per_image`` to multiply the base price by
        size / quality factors.
    :ivar monthly_tiers: forward-looking tier configuration; reserved.
    :ivar status: ``active`` / ``inactive`` / ``draft``; only ``active``
        rows are eligible at request time.
    :ivar effective_from / effective_to: time-window the rule applies.
        ``effective_to`` of ``None`` means "until further notice".
    :ivar extra_config: free-form JSON; preserved verbatim in the
        ``user_pricing_snapshot`` column.
    """

    id: int
    uuid: str
    domain: str
    plan_code: str
    company_uuid: str | None
    pricing_mode: str
    plan_name: str | None = None
    price_per_million_input_tokens: Decimal | None = None
    price_per_million_output_tokens: Decimal | None = None
    price_per_million_thoughts_tokens: Decimal | None = None
    price_per_million_cache_creation_input_tokens: Decimal | None = None
    price_per_million_cache_read_input_tokens: Decimal | None = None
    price_per_image: Decimal | None = None
    price_per_second: Decimal | None = None
    price_per_request: Decimal | None = None
    dimension_multipliers: dict[str, Any] = field(default_factory=dict)
    monthly_tiers: list[Any] = field(default_factory=list)
    currency: str = "CNY"
    status: str = "active"
    effective_from: datetime | None = None
    effective_to: datetime | None = None
    extra_config: dict[str, Any] = field(default_factory=dict)
    creator: str | None = None
    modifier: str | None = None
    gmt_create: datetime | None = None
    gmt_modified: datetime | None = None
    # Dual-track image pricing (migration 118). Only meaningful for
    # ``domain='image' AND pricing_mode='per_token'``; ``None`` elsewhere.
    price_per_million_image_input_tokens: Decimal | None = None
    fallback_price_per_image: Decimal | None = None
    tokens_multiplier: Decimal | None = None
    # Image text-output axis (migration 119); image + per_token only.
    # ``None`` = text output is billed at ``price_per_million_output_tokens``.
    price_per_million_text_output_tokens: Decimal | None = None
    # 1h prompt-cache write (migration 138); llm only.
    # ``None`` = 1h writes are billed at the cache-write price.
    price_per_million_cache_creation_1h_input_tokens: Decimal | None = None


@dataclass(slots=True)
class PricingListFilters:
    """Filters for paginated pricing administration queries."""

    domain: str | None = None
    status: str | None = None
    company_uuid: str | None = None
    plan_code_ilike: str | None = None


@dataclass(slots=True)
class PricingUpsertCommand:
    """Input payload for the dev-only ``PricingRepository.upsert``.

    Mirrors :class:`PricingRecord` minus the auto-managed ``id``.
    ``uuid`` is the natural key; passing the same UUID a second time
    updates the existing row (in-place) without inserting a new one.
    """

    uuid: str
    domain: str
    plan_code: str
    company_uuid: str | None
    pricing_mode: str
    plan_name: str | None = None
    price_per_million_input_tokens: Decimal | None = None
    price_per_million_output_tokens: Decimal | None = None
    price_per_million_thoughts_tokens: Decimal | None = None
    price_per_million_cache_creation_input_tokens: Decimal | None = None
    price_per_million_cache_read_input_tokens: Decimal | None = None
    price_per_image: Decimal | None = None
    price_per_second: Decimal | None = None
    price_per_request: Decimal | None = None
    dimension_multipliers: dict[str, Any] = field(default_factory=dict)
    monthly_tiers: list[Any] = field(default_factory=list)
    currency: str = "CNY"
    status: str = "active"
    effective_from: datetime | None = None
    effective_to: datetime | None = None
    extra_config: dict[str, Any] = field(default_factory=dict)
    creator: str | None = None
    modifier: str | None = None
    price_per_million_image_input_tokens: Decimal | None = None
    fallback_price_per_image: Decimal | None = None
    tokens_multiplier: Decimal | None = None
    price_per_million_text_output_tokens: Decimal | None = None
    price_per_million_cache_creation_1h_input_tokens: Decimal | None = None


class PricingRepository(Protocol):
    """Protocol for the ``pricing`` table."""

    async def get_by_id(self, pricing_id: int) -> PricingRecord | None:
        """Look up a single pricing row by primary key."""
        ...

    async def get_by_uuid(self, pricing_uuid: str) -> PricingRecord | None:
        """Look up a single pricing row by stable ``pricing.uuid``."""
        ...

    async def list_by_ids(self, pricing_ids: set[int]) -> dict[int, PricingRecord]:
        """Batch-fetch pricing rows keyed by primary key.

        Used by the public capability projection layer to avoid an
        N+1 query when listing models with their pricing summaries.
        Implementations must return a dict keyed by ``id`` so callers
        can map a catalog ``pricing_id`` to its :class:`PricingRecord`
        in O(1); ids not found in SQL are omitted from the result.
        Passing an empty set returns an empty dict without issuing a
        query.
        """
        ...

    async def list_by_uuids(
        self,
        pricing_uuids: set[str],
    ) -> dict[str, PricingRecord]:
        """Batch-fetch pricing rows keyed by stable UUID."""
        ...

    async def list_active(
        self,
        *,
        domain: str | None = None,
        company_uuid: str | None = None,
    ) -> list[PricingRecord]:
        """List active pricing rules, optionally filtered by domain and/or
        company. Used by management pages and the calculator's company
        scope resolver."""
        ...

    async def upsert(self, command: PricingUpsertCommand) -> PricingRecord:
        """Insert or update a pricing row keyed by ``uuid``.

        Shared by the dev-only SQL-config API and the formal ``/v1/pricing``
        management routes.
        """
        ...

    async def list_page(
        self,
        *,
        filters: PricingListFilters,
        limit: int,
        offset: int,
    ) -> tuple[list[PricingRecord], int]:
        """Return a page of pricing rows plus total count matching filters."""
        ...

    async def list_effective_options(
        self,
        *,
        domain: str | None,
        company_uuid: str | None,
        at_utc: datetime,
        include_company_scoped: bool = False,
    ) -> list[PricingRecord]:
        """Active rows whose effective window contains ``at_utc``.

        Used by ``GET /v1/pricing/options`` for configuration dropdowns.

        Default behaviour (``company_uuid is None`` and
        ``include_company_scoped`` False) returns only default-scope
        rules (``company_uuid IS NULL``) so admin UIs do not
        accidentally surface another company's bespoke prices when no
        scope was specified. Pass ``company_uuid=...`` to scope to a
        single company (returns rules for that company plus default
        rules), or ``include_company_scoped=True`` with no
        ``company_uuid`` to return every active rule (intended for
        global audit views).
        """
        ...

    async def find_by_scope(
        self,
        *,
        company_uuid: str | None,
        domain: str,
        plan_code: str,
        effective_from: datetime,
        exclude_uuid: str | None = None,
    ) -> PricingRecord | None:
        """Look up the existing rule that occupies a unique-scope slot.

        Used by the application service to pre-check uniqueness before
        an upsert lands in PostgreSQL. The check covers the full
        ``(company_uuid, domain, plan_code, effective_from)`` key,
        including default-scope (NULL ``company_uuid``) rows which the
        ANSI ``UNIQUE`` constraint treats as distinct (see migration
        ``004_pricing_default_scope_unique.sql``).

        :param exclude_uuid: ignore the row with this UUID, so a
            patch that does not move the row out of its current scope
            does not collide with itself.
        """
        ...

    async def find_active_window_overlap(
        self,
        *,
        company_uuid: str | None,
        domain: str,
        plan_code: str,
        effective_from: datetime,
        effective_to: datetime | None,
        exclude_uuid: str | None = None,
    ) -> PricingRecord | None:
        """Find an active rule whose effective window overlaps this rule.

        This is the business-level guard for pricing versions. The DB
        unique key only prevents exact duplicate ``effective_from``
        values, but runtime selection needs a stronger invariant: for
        one ``(company_uuid, domain, plan_code)`` there must be at most
        one active row at any instant. Windows are treated as half-open
        intervals, ``[effective_from, effective_to)``; ``effective_to``
        of ``None`` means "open ended". Therefore a next version whose
        ``effective_from`` equals the previous version's
        ``effective_to`` is allowed, while any true overlap is rejected.
        """
        ...
