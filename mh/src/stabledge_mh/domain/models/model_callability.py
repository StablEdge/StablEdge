from dataclasses import dataclass
from datetime import datetime

from stabledge_mh.domain.enums.model_callability_enum import (
    CredentialRoute,
    ModelCallabilityReason,
)
from stabledge_mh.domain.models.pricing_policy import PricingPolicy
from stabledge_mh.domain.models.request_principal import RequestPrincipal


@dataclass(frozen=True, slots=True)
class CatalogCallabilityState:
    uuid: str
    status: str
    visibility: str
    domain: str
    provider: str | None
    provider_model_name: str | None
    pricing_uuid: str | None


@dataclass(frozen=True, slots=True)
class PricingCallabilityState:
    uuid: str
    status: str
    domain: str
    company_uuid: str | None
    effective_from: datetime | None
    effective_to: datetime | None


@dataclass(frozen=True, slots=True)
class PoolCallabilityState:
    uuid: str
    status: str
    provider: str
    runtime: str | None


@dataclass(frozen=True, slots=True)
class PoolKeyCallabilityState:
    status: str
    provider: str | None
    runtime: str | None


@dataclass(frozen=True, slots=True)
class AssignmentCallabilityState:
    status: str
    effective_from: datetime | None
    effective_to: datetime | None


@dataclass(frozen=True, slots=True)
class ModelCallabilityInput:
    model_id: str
    provider: str
    provider_model_name: str
    runtime: str | None
    config_status: str
    pricing_uuid: str | None
    api_pool_uuid: str | None
    catalog: CatalogCallabilityState | None
    pricing: PricingCallabilityState | None
    policy: PricingPolicy | None
    principal: RequestPrincipal
    at_utc: datetime
    provider_credential_scopes: frozenset[tuple[str, str | None]] = frozenset()
    pool: PoolCallabilityState | None = None
    pool_keys: tuple[PoolKeyCallabilityState, ...] = ()
    assignment: AssignmentCallabilityState | None = None


@dataclass(frozen=True, slots=True)
class ModelCallabilityDecision:
    model_id: str
    callable: bool
    visible: bool
    credential_route: CredentialRoute
    reasons: tuple[ModelCallabilityReason, ...]
    evaluated_at_utc: datetime


__all__ = [
    "AssignmentCallabilityState",
    "CatalogCallabilityState",
    "ModelCallabilityDecision",
    "ModelCallabilityInput",
    "PoolCallabilityState",
    "PoolKeyCallabilityState",
    "PricingCallabilityState",
]
