"""Lookup helpers for the provider runtime catalogue.

Lives next to :mod:`provider_runtime_catalog` so the catalogue file
can stay focused on the row data and the dataclass shape, while the
query surface (``lookup`` / ``lookup_active`` / ``runtime_options`` /
…) keeps a stable import path consumers depend on. All helpers
operate on :data:`PROVIDER_RUNTIME_CATALOG` directly; they are pure
read-only views and never mutate the underlying tuple.

Every helper is scoped to the running distribution (``MH_DISTRIBUTION``):
rows whose ``distributions`` do not include it behave as if absent.
Only :mod:`provider_runtime_catalog_validation` reads the raw tuple.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from stabledge_mh.config.distribution import available_in_current
from stabledge_mh.config.llm_constants import RUNTIME_STATUS_ACTIVE

if TYPE_CHECKING:
    from stabledge_mh.domain.enums.provider_enum import ProviderEnum
    from stabledge_mh.providers.llm.provider_runtime_catalog import ProviderRuntimeSpec


def all_specs() -> tuple[ProviderRuntimeSpec, ...]:
    """Return the catalogue rows shipped in this distribution (active + inactive)."""
    # Imported here, not at the top: the catalogue re-exports these helpers at
    # its end, so a top-level import made "import this module first" a circular
    # import (seen when app.lite.config_loader was the first import).
    from stabledge_mh.providers.llm.provider_runtime_catalog import PROVIDER_RUNTIME_CATALOG

    return tuple(
        spec for spec in PROVIDER_RUNTIME_CATALOG if available_in_current(spec.distributions)
    )


def active_specs() -> tuple[ProviderRuntimeSpec, ...]:
    """Return only :data:`RUNTIME_STATUS_ACTIVE` rows."""
    return tuple(spec for spec in all_specs() if spec.status == RUNTIME_STATUS_ACTIVE)


def lookup(provider: ProviderEnum, runtime: str) -> ProviderRuntimeSpec | None:
    """Lookup any spec by ``(provider, runtime)`` regardless of status."""
    for spec in all_specs():
        if spec.provider == provider and spec.runtime == runtime:
            return spec
    return None


def lookup_active(provider: ProviderEnum, runtime: str) -> ProviderRuntimeSpec | None:
    """Lookup only when the spec exists and is currently active."""
    spec = lookup(provider, runtime)
    if spec is not None and spec.status == RUNTIME_STATUS_ACTIVE:
        return spec
    return None


def is_active_runtime(provider: ProviderEnum, runtime: str) -> bool:
    """Convenience predicate for write-validation paths."""
    return lookup_active(provider, runtime) is not None


def runtime_options(*, include_inactive: bool = False) -> tuple[ProviderRuntimeSpec, ...]:
    """Return runtimes for the discovery API.

    :param include_inactive: when False (default), filter to
        :data:`RUNTIME_STATUS_ACTIVE` rows so anonymous callers never
        learn about placeholder runtimes that exist only as inert
        catalogue entries. Admin-token callers may opt in by passing
        ``include_inactive=True``.
    """
    if include_inactive:
        return all_specs()
    return active_specs()
