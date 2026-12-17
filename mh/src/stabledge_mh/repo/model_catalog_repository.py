"""Repository protocol for ``model_catalog``."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Protocol


@dataclass(slots=True)
class ModelCatalogRecord:
    """Domain projection of one ``model_catalog`` row."""

    id: int
    uuid: str
    domain: str
    model_id: str
    provider: str | None
    provider_model_name: str | None
    display_name: str | None
    description: str | None
    pricing_id: int | None
    pricing_uuid: str | None = None
    tags: list[Any] = field(default_factory=list)
    sort_order: int = 1000
    visibility: str = "internal"
    lifecycle: str = "ga"
    status: str = "active"
    extra_config: dict[str, Any] = field(default_factory=dict)
    public_listed: bool = False
    # migration 134: public price list display data.
    vendor_id: str | None = None
    display_name_en: str | None = None
    featured: bool = False
    public_badges: list[str] = field(default_factory=list)
    creator: str | None = None
    modifier: str | None = None
    gmt_create: datetime | None = None
    gmt_modified: datetime | None = None


@dataclass(slots=True)
class ModelCatalogListFilters:
    """Filters for paginated catalog administration queries."""

    domain: str | None = None
    provider: str | None = None
    provider_model_name: str | None = None
    keyword: str | None = None
    visibility: str | None = None
    lifecycle: str | None = None
    status: str | None = None
    vendor_id: str | None = None
    public_listed: bool | None = None
    featured: bool | None = None


@dataclass(slots=True)
class ModelCatalogUpsertCommand:
    """Insert/update payload keyed by ``uuid``."""

    uuid: str
    domain: str
    model_id: str
    provider: str
    provider_model_name: str
    display_name: str | None
    description: str | None
    pricing_id: int | None
    tags: list[Any]
    sort_order: int
    visibility: str
    lifecycle: str
    status: str
    extra_config: dict[str, Any]
    creator: str | None = None
    modifier: str | None = None
    pricing_uuid: str | None = None
    # Update paths must carry the stored value forward (see
    # ``_record_to_upsert_command``); the default only applies to inserts.
    public_listed: bool = False
    vendor_id: str | None = None
    display_name_en: str | None = None
    featured: bool = False
    public_badges: list[str] = field(default_factory=list)


class ModelCatalogRepository(Protocol):
    """Protocol for ``model_catalog``."""

    async def get_by_uuid(self, catalog_uuid: str) -> ModelCatalogRecord | None:
        """Look up one row by stable UUID."""
        ...

    async def find_by_provider_scope(
        self,
        *,
        domain: str,
        provider: str,
        provider_model_name: str,
        exclude_uuid: str | None = None,
        active_only: bool = True,
    ) -> ModelCatalogRecord | None:
        """Return a row matching the business natural key, if any.

        :param active_only: when ``True`` (default) only rows with
            ``status='active'`` are returned -- this is the calculator
            / billing-path contract so an inactive binding cannot leak
            into pricing while the capability surface
            (``list_active_by_domain``) hides it. The management
            uniqueness check passes ``active_only=False`` because the
            DB unique key spans every status (see
            ``uk_model_catalog_provider_model``).
        """
        ...

    async def list_page(
        self,
        *,
        filters: ModelCatalogListFilters,
        limit: int,
        offset: int,
    ) -> tuple[list[ModelCatalogRecord], int]:
        """Return a page plus total count."""
        ...

    async def list_active_by_domain(self, *, domain: str) -> list[ModelCatalogRecord]:
        """Return every active catalog row for ``domain``.

        Used by the public capability projection layer (``/v1/image/
        capability*`` and the ``/v1/image/models`` pricing summary) to
        load the catalog binding in a single round-trip instead of
        looking up one row per model. Implementations must filter to
        ``status='active'`` rows so the result set never carries
        retired bindings that should not be surfaced publicly.
        """
        ...

    async def upsert(self, command: ModelCatalogUpsertCommand) -> ModelCatalogRecord:
        """Insert or update keyed by ``uuid``."""
        ...

    async def count_by_vendor_id(self, vendor_id: str) -> int:
        """Count catalog rows (any status) referencing ``vendor_id``.

        Used to refuse a vendor delete with 409 + ``catalog_count`` before
        the database foreign key (``ON DELETE RESTRICT``) would.
        """
        ...

    async def count_grouped_by_vendor(self) -> dict[str, int]:
        """``{vendor_id: catalog row count}`` over every status (vendor listing)."""
        ...
