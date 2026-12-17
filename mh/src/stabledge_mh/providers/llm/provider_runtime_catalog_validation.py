"""Self-validation for :data:`PROVIDER_RUNTIME_CATALOG`.

Lives next to :mod:`provider_runtime_catalog` because the validator
is the only consumer of the catalogue's invariants and importing it
on every catalog import keeps the failure mode "module load time"
rather than "first request". Splitting the logic out keeps the
catalogue file focused on row data, in line with LLM 工程化规范
§2.2 ("文件体量规范").

The router-level "active spec adapter_keys exist as instances" check
is intentionally NOT performed here — that lookup needs the DI graph
and runs as a startup hook in :mod:`app.main`. This module only
enforces invariants the catalogue tuple can self-check without any
external dependencies, so importing the catalog from a unit test
never demands DI wiring.
"""

from __future__ import annotations

from stabledge_mh.config.llm_constants import (
    RUNTIME_AUTH_STYLES,
    RUNTIME_STATUS_ACTIVE,
    RUNTIME_STATUSES,
)
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum
from stabledge_mh.providers.llm.runtime_adapter_channels import RUNTIME_CHANNEL_CAPABILITY


class ProviderRuntimeCatalogError(RuntimeError):
    """Raised at module-import / startup when the catalogue is malformed."""


def _validate_runtime_identifier(runtime: str) -> None:
    if not runtime or not runtime.replace("_", "").isalnum():
        raise ProviderRuntimeCatalogError(
            f"runtime identifier '{runtime}' must be non-empty "
            f"and contain only alphanumerics and underscores"
        )


def _validate_endpoints(runtime: str, endpoints: tuple[RouteCapabilityEnum, ...]) -> None:
    # The catalogue re-exports this module at its end; importing it lazily keeps
    # "import this module first" free of a circular import.
    from stabledge_mh.providers.llm.provider_runtime_catalog import RUNTIME_LLM_ROUTE_CAPABILITIES

    for capability in endpoints:
        if capability not in RUNTIME_LLM_ROUTE_CAPABILITIES:
            raise ProviderRuntimeCatalogError(
                f"runtime '{runtime}' declares non-LLM capability "
                f"'{capability.value}'; expected one of "
                f"{sorted(c.value for c in RUNTIME_LLM_ROUTE_CAPABILITIES)}"
            )


def _validate_adapter_channels(
    runtime: str,
    endpoints: tuple[RouteCapabilityEnum, ...],
    adapter_keys: object,
    status: str,
) -> set[RouteCapabilityEnum]:
    """Validate the adapter_keys mapping and return the set of
    :class:`RouteCapabilityEnum` values whose channel is bound.

    ``MESSAGES_UNIFIED`` covers ``MESSAGES`` per
    :data:`RUNTIME_CHANNEL_CAPABILITY`, so a runtime that lists
    ``RouteCapabilityEnum.MESSAGES`` may serve it via either
    ``RuntimeAdapterChannel.MESSAGES`` (native) or
    ``RuntimeAdapterChannel.MESSAGES_UNIFIED`` (general_completions
    bridge), but never both.
    """
    endpoint_set = set(endpoints)
    seen_capabilities: set[RouteCapabilityEnum] = set()
    for channel in adapter_keys:
        covered = RUNTIME_CHANNEL_CAPABILITY[channel]
        if covered not in endpoint_set:
            raise ProviderRuntimeCatalogError(
                f"runtime '{runtime}' has adapter_keys channel "
                f"'{channel.value}' (covering '{covered.value}') but "
                f"does not list that capability under endpoints"
            )
        if covered in seen_capabilities:
            raise ProviderRuntimeCatalogError(
                f"runtime '{runtime}' has multiple adapter_keys "
                f"channels covering capability '{covered.value}'; "
                f"each capability must be served by exactly one channel"
            )
        seen_capabilities.add(covered)

    if status == RUNTIME_STATUS_ACTIVE:
        missing = [
            capability.value for capability in endpoints if capability not in seen_capabilities
        ]
        if missing:
            raise ProviderRuntimeCatalogError(
                f"active runtime '{runtime}' missing adapter_keys for capabilities: {missing}"
            )
    return seen_capabilities


def validate_catalog() -> None:
    """Run every self-check across :data:`PROVIDER_RUNTIME_CATALOG`."""
    from stabledge_mh.providers.llm.provider_runtime_catalog import PROVIDER_RUNTIME_CATALOG

    seen: set[tuple[ProviderEnum, str]] = set()
    runtimes: set[str] = set()
    for spec in PROVIDER_RUNTIME_CATALOG:
        if spec.status not in RUNTIME_STATUSES:
            raise ProviderRuntimeCatalogError(
                f"unknown status '{spec.status}' for runtime '{spec.runtime}'"
            )
        if spec.auth_style not in RUNTIME_AUTH_STYLES:
            raise ProviderRuntimeCatalogError(
                f"unknown auth_style '{spec.auth_style}' for runtime '{spec.runtime}'"
            )
        _validate_runtime_identifier(spec.runtime)

        # ``runtime`` strings must be globally unique - they are used
        # as admin-API keys and the (provider, runtime) tuple is the
        # foreign-key analogue from ``model_config`` /
        # ``provider_api_key`` rows.
        if spec.runtime in runtimes:
            raise ProviderRuntimeCatalogError(f"duplicate runtime identifier '{spec.runtime}'")
        runtimes.add(spec.runtime)

        key = (spec.provider, spec.runtime)
        if key in seen:
            raise ProviderRuntimeCatalogError(
                f"duplicate (provider, runtime) entry: {spec.provider.value}/{spec.runtime}"
            )
        seen.add(key)

        _validate_endpoints(spec.runtime, spec.endpoints)
        _validate_adapter_channels(spec.runtime, spec.endpoints, spec.adapter_keys, spec.status)


# Run once at import time so a malformed row stops the application
# from booting (and a unit-test suite from collecting).
validate_catalog()
