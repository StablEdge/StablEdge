"""Frozen DTOs that carry validated OSS bucket configuration.

These dataclasses are the boundary between
:mod:`app.services.yaml_oss_bucket_loader` (responsible for IO,
schema validation, env resolution) and everything downstream
(:mod:`failover_object_storage`, :mod:`circuit_breaker`, the
composition root). Once a :class:`OssBucketsConfig` has been built
it must NOT be mutated; downstream consumers cache it through the
YAML signature decorator and rely on identity-equality for cache
hits.

Relation to the rest of the OSS stack:

* :mod:`app.services.yaml_oss_bucket_loader` constructs instances of
  these classes after running every validator in
  :mod:`app.services.yaml_oss_bucket_validators`.
* :func:`OssBucketsConfig.by_service` is the ONLY supported way for
  downstream code to obtain a service-scoped slice; the loader does
  not expose the raw list so callers cannot accidentally read across
  service boundaries.
* :class:`OssBucketConfig.failover` and ``.circuit_breaker`` parameters
  come from the YAML's top-level ``failover`` section; per-bucket
  overrides are intentionally NOT supported in this iteration to keep
  the operating model simple.

Not the place for:

* YAML parsing or env-var resolution (loader's job).
* HTTP / oss2 calls (failover decorator + adapter).
* In-memory bucket selection (failover decorator).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from types import MappingProxyType
from typing import Mapping

from stabledge_mh.domain.enums.oss_bucket_role_enum import OssBucketRoleEnum
from stabledge_mh.domain.enums.oss_service_enum import OssServiceEnum
from stabledge_mh.infra.storage.oss_bucket_constants import StorageErrorKind


@dataclass(frozen=True, slots=True)
class OssBucketCredentials:
    """Resolved credentials for one bucket.

    The loader resolves the env-var **names** stored in YAML into
    actual AK / SK values and packs them into this object. The
    string values never round-trip back to YAML and never appear in
    log output — :meth:`__repr__` is overridden to redact them.
    """

    access_key_id: str
    access_key_secret: str
    access_key_id_env_name: str
    access_key_secret_env_name: str

    def __repr__(self) -> str:  # pragma: no cover - cosmetic only
        return (
            "OssBucketCredentials("
            f"access_key_id_env_name={self.access_key_id_env_name!r}, "
            f"access_key_secret_env_name={self.access_key_secret_env_name!r}, "
            "access_key_id=<redacted>, access_key_secret=<redacted>)"
        )


@dataclass(frozen=True, slots=True)
class OssBucketConfig:
    """One validated OSS bucket entry.

    Constructed exclusively by the loader after every field has
    passed schema + env validation. ``service`` is a single
    :class:`OssServiceEnum` member; one logical bucket entry is
    bound to exactly one service so failover never accidentally
    moves writes across service domains.
    """

    name: str
    service: OssServiceEnum
    role: OssBucketRoleEnum
    enabled: bool
    weight: int
    endpoint: str
    bucket: str
    public_base_url: str | None
    region: str | None
    credentials: OssBucketCredentials


@dataclass(frozen=True, slots=True)
class OssCircuitBreakerConfig:
    """Per-bucket circuit breaker parameters."""

    failure_threshold: int
    open_seconds: int
    half_open_probe_count: int


@dataclass(frozen=True, slots=True)
class OssFailoverConfig:
    """Failover policy applied to every service slice."""

    max_attempts: int
    retryable_kinds: frozenset[StorageErrorKind]
    circuit_breaker: OssCircuitBreakerConfig


@dataclass(frozen=True, slots=True)
class OssDefaultsConfig:
    """Top-level defaults that the loader fills in for every bucket."""

    request_timeout_seconds: int


@dataclass(frozen=True, slots=True)
class ServiceBucketSlice:
    """Bucket subset for one service.

    Returned by :meth:`OssBucketsConfig.by_service` to decouple the
    composition root from list / role-tier iteration. The lists are
    pre-filtered to ``enabled=True`` so the failover decorator never
    sees a disabled bucket.
    """

    service: OssServiceEnum
    primaries: tuple[OssBucketConfig, ...]
    fallbacks: tuple[OssBucketConfig, ...]

    @property
    def has_any_enabled(self) -> bool:
        """Return True iff the slice has at least one enabled bucket."""
        return bool(self.primaries) or bool(self.fallbacks)


# Service slice for absent / fully disabled services. Returned by
# ``OssBucketsConfig.by_service`` so callers can branch on
# ``has_any_enabled`` instead of handling ``None``.
_EMPTY_PRIMARIES: tuple[OssBucketConfig, ...] = ()
_EMPTY_FALLBACKS: tuple[OssBucketConfig, ...] = ()


@dataclass(frozen=True, slots=True)
class OssBucketsConfig:
    """Top-level parsed OSS bucket catalog.

    ``buckets`` retains the YAML declaration order so log output
    matches the operator's mental model. ``by_service_index`` is a
    derived view rebuilt by :func:`__post_init__`-style factory in
    the loader (we keep the dataclass frozen, so the loader builds
    the index up front and hands it in).
    """

    version: int
    defaults: OssDefaultsConfig
    failover: OssFailoverConfig
    buckets: tuple[OssBucketConfig, ...] = field(default_factory=tuple)
    services_index: Mapping[OssServiceEnum, ServiceBucketSlice] = field(
        default_factory=lambda: MappingProxyType({})
    )

    @property
    def is_empty(self) -> bool:
        """``True`` when no bucket is declared (operational default)."""
        return not self.buckets

    def by_service(self, service: OssServiceEnum) -> ServiceBucketSlice:
        """Return the slice for ``service`` (empty when absent)."""
        slice_ = self.services_index.get(service)
        if slice_ is not None:
            return slice_
        return ServiceBucketSlice(
            service=service,
            primaries=_EMPTY_PRIMARIES,
            fallbacks=_EMPTY_FALLBACKS,
        )

    def services(self) -> frozenset[OssServiceEnum]:
        """Return the set of services with at least one enabled bucket."""
        return frozenset(
            service for service, slice_ in self.services_index.items() if slice_.has_any_enabled
        )

    def has_service(self, service: OssServiceEnum) -> bool:
        """Return ``True`` iff ``service`` has at least one enabled bucket."""
        slice_ = self.services_index.get(service)
        return slice_ is not None and slice_.has_any_enabled


def build_services_index(
    buckets: tuple[OssBucketConfig, ...],
) -> Mapping[OssServiceEnum, ServiceBucketSlice]:
    """Group ``buckets`` by ``service`` + ``role`` into immutable slices.

    Disabled buckets are excluded so downstream consumers never see
    them; the loader is still responsible for raising on duplicate
    names regardless of ``enabled`` status (duplicate detection
    happens before this helper runs).
    """
    primaries_by_service: dict[OssServiceEnum, list[OssBucketConfig]] = {}
    fallbacks_by_service: dict[OssServiceEnum, list[OssBucketConfig]] = {}

    for bucket in buckets:
        if not bucket.enabled:
            continue
        if bucket.role is OssBucketRoleEnum.PRIMARY:
            primaries_by_service.setdefault(bucket.service, []).append(bucket)
        else:
            fallbacks_by_service.setdefault(bucket.service, []).append(bucket)

    services = set(primaries_by_service) | set(fallbacks_by_service)
    return MappingProxyType(
        {
            service: ServiceBucketSlice(
                service=service,
                primaries=tuple(primaries_by_service.get(service, [])),
                fallbacks=tuple(fallbacks_by_service.get(service, [])),
            )
            for service in services
        }
    )


__all__ = [
    "OssBucketConfig",
    "OssBucketCredentials",
    "OssBucketsConfig",
    "OssCircuitBreakerConfig",
    "OssDefaultsConfig",
    "OssFailoverConfig",
    "ServiceBucketSlice",
    "build_services_index",
]
