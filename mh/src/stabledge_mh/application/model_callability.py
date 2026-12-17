from dataclasses import dataclass

from stabledge_mh.domain.models.pricing_policy import PricingPolicy
from stabledge_mh.repo.model_catalog_repository import ModelCatalogRecord
from stabledge_mh.repo.pricing_repository import PricingRecord


@dataclass(frozen=True, slots=True)
class ModelCallabilityCandidate:
    model_id: str
    provider: str
    provider_model_name: str
    runtime: str | None
    config_status: str
    pricing_uuid: str | None
    api_pool_uuid: str | None
    catalog: ModelCatalogRecord | None
    pricing: PricingRecord | None
    policy: PricingPolicy | None


__all__ = ["ModelCallabilityCandidate"]
