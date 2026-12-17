"""Batch loader around the pure model callability evaluator."""

from __future__ import annotations

import asyncio
from datetime import datetime

from stabledge_mh.application.model_callability import ModelCallabilityCandidate
from stabledge_mh.domain.enums.model_callability_enum import (
    CredentialRoute,
)
from stabledge_mh.domain.enums.model_callability_enum import (
    ModelCallabilityReason as Reason,
)
from stabledge_mh.domain.enums.provider_enum import (
    OPENAI_COMPATIBLE_KEY_POOL_PROVIDERS,
    ProviderEnum,
)
from stabledge_mh.domain.exceptions.api_pool_exception import ApiPoolAccessDeniedError
from stabledge_mh.domain.exceptions.model_callability_exception import ModelNotCallableError
from stabledge_mh.domain.models.model_callability import (
    AssignmentCallabilityState,
    CatalogCallabilityState,
    ModelCallabilityDecision,
    ModelCallabilityInput,
    PoolCallabilityState,
    PoolKeyCallabilityState,
    PricingCallabilityState,
)
from stabledge_mh.domain.models.request_principal import RequestPrincipal
from stabledge_mh.repo.api_pool_repository import ApiPoolRepository
from stabledge_mh.repo.model_catalog_repository import ModelCatalogRepository
from stabledge_mh.repo.model_config_repository import ModelConfigRepository
from stabledge_mh.repo.pricing_policy_repository import PricingPolicyRepository
from stabledge_mh.repo.pricing_repository import PricingRepository
from stabledge_mh.repo.provider_api_key_repository import ProviderApiKeyRepository
from stabledge_mh.services.model_callability_evaluator import ModelCallabilityEvaluator
from stabledge_mh.services.model_registry_service import RegisteredModel

_ACCESS_REASONS = {
    Reason.AUTHENTICATED_COMPANY_REQUIRED,
    Reason.ASSIGNMENT_MISSING,
    Reason.ASSIGNMENT_INACTIVE,
    Reason.ASSIGNMENT_NOT_EFFECTIVE,
}


class ModelCallabilityService:
    def __init__(
        self,
        *,
        catalog_repository: ModelCatalogRepository,
        pricing_repository: PricingRepository,
        policy_repository: PricingPolicyRepository | None,
        provider_key_repository: ProviderApiKeyRepository,
        api_pool_repository: ApiPoolRepository,
        model_config_repository: ModelConfigRepository | None = None,
        evaluator: ModelCallabilityEvaluator | None = None,
    ) -> None:
        self._catalog_repository = catalog_repository
        self._pricing_repository = pricing_repository
        self._policy_repository = policy_repository
        self._provider_key_repository = provider_key_repository
        self._api_pool_repository = api_pool_repository
        self._model_config_repository = model_config_repository
        self._evaluator = evaluator or ModelCallabilityEvaluator()

    async def evaluate_registered(
        self,
        model: RegisteredModel,
        *,
        principal: RequestPrincipal,
        at_utc: datetime,
    ) -> ModelCallabilityDecision:
        catalog, pricing, policy = await asyncio.gather(
            self._catalog(model.catalog_uuid),
            self._pricing(model.pricing_uuid),
            self._policy(model.model_id),
        )
        return await self._evaluate_one(
            ModelCallabilityCandidate(
                model_id=model.model_id,
                provider=model.provider.value,
                provider_model_name=model.provider_model_name,
                runtime=model.runtime,
                config_status="active",
                pricing_uuid=model.pricing_uuid,
                api_pool_uuid=model.api_pool_uuid,
                catalog=catalog,
                pricing=pricing,
                policy=policy,
            ),
            principal=principal,
            at_utc=at_utc,
        )

    async def evaluate_model_id(
        self,
        model_id: str,
        *,
        principal: RequestPrincipal,
        at_utc: datetime,
    ) -> ModelCallabilityDecision:
        config = (
            await self._model_config_repository.get_by_model_id(model_id)
            if self._model_config_repository is not None
            else None
        )
        if config is None:
            return ModelCallabilityDecision(
                model_id=model_id,
                callable=False,
                visible=False,
                credential_route=CredentialRoute.NONE,
                reasons=(Reason.CONFIG_MISSING,),
                evaluated_at_utc=at_utc,
            )
        catalog, pricing, policy = await asyncio.gather(
            self._catalog(config.catalog_uuid),
            self._pricing(config.pricing_uuid),
            self._policy(model_id),
        )
        return await self._evaluate_one(
            ModelCallabilityCandidate(
                model_id=model_id,
                provider=config.provider.value,
                provider_model_name=config.provider_model_name,
                runtime=config.runtime,
                config_status=config.status.value,
                pricing_uuid=config.pricing_uuid,
                api_pool_uuid=config.api_pool_uuid,
                catalog=catalog,
                pricing=pricing,
                policy=policy,
            ),
            principal=principal,
            at_utc=at_utc,
        )

    async def evaluate_candidates(
        self,
        candidates: list[ModelCallabilityCandidate],
        *,
        principal: RequestPrincipal,
        at_utc: datetime,
    ) -> dict[str, ModelCallabilityDecision]:
        scopes = _credential_scopes(candidates)
        pool_uuids = {item.api_pool_uuid for item in candidates if item.api_pool_uuid}
        available_scopes, pool_snapshot = await asyncio.gather(
            self._provider_key_repository.list_active_scopes(scopes),
            self._api_pool_repository.load_callability_snapshot(
                pool_uuids,
                company_uuid=principal.company_uuid if principal.authenticated else None,
            ),
        )
        decisions = {}
        for candidate in candidates:
            pool_uuid = candidate.api_pool_uuid
            pool = pool_snapshot.pools.get(pool_uuid) if pool_uuid else None
            assignment = pool_snapshot.assignments_by_pool.get(pool_uuid) if pool_uuid else None
            decisions[candidate.model_id] = self._evaluator.evaluate(
                ModelCallabilityInput(
                    model_id=candidate.model_id,
                    provider=candidate.provider,
                    provider_model_name=candidate.provider_model_name,
                    runtime=candidate.runtime,
                    config_status=candidate.config_status,
                    pricing_uuid=candidate.pricing_uuid,
                    api_pool_uuid=pool_uuid,
                    catalog=_catalog_state(candidate.catalog),
                    pricing=_pricing_state(candidate.pricing),
                    policy=candidate.policy,
                    principal=principal,
                    at_utc=at_utc,
                    provider_credential_scopes=frozenset(available_scopes),
                    pool=_pool_state(pool),
                    pool_keys=tuple(
                        _key_state(item) for item in pool_snapshot.keys_by_pool.get(pool_uuid, [])
                    )
                    if pool_uuid
                    else (),
                    assignment=_assignment_state(assignment),
                )
            )
        return decisions

    async def _evaluate_one(
        self,
        candidate: ModelCallabilityCandidate,
        *,
        principal: RequestPrincipal,
        at_utc: datetime,
    ) -> ModelCallabilityDecision:
        return (
            await self.evaluate_candidates(
                [candidate],
                principal=principal,
                at_utc=at_utc,
            )
        )[candidate.model_id]

    async def _catalog(self, catalog_uuid: str | None):
        return await self._catalog_repository.get_by_uuid(catalog_uuid) if catalog_uuid else None

    async def _pricing(self, pricing_uuid: str | None):
        return await self._pricing_repository.get_by_uuid(pricing_uuid) if pricing_uuid else None

    async def _policy(self, model_id: str):
        return (
            await self._policy_repository.get_by_model_id(model_id)
            if self._policy_repository is not None
            else None
        )

    @staticmethod
    def require_callable(decision: ModelCallabilityDecision) -> None:
        if decision.callable:
            return
        if any(reason in _ACCESS_REASONS for reason in decision.reasons):
            raise ApiPoolAccessDeniedError("authenticated company cannot call this dedicated model")
        raise ModelNotCallableError(decision.reasons)


def _credential_scopes(
    candidates: list[ModelCallabilityCandidate],
) -> set[tuple[ProviderEnum, str | None]]:
    scopes: set[tuple[ProviderEnum, str | None]] = set()
    for candidate in candidates:
        if candidate.api_pool_uuid:
            continue
        try:
            provider = ProviderEnum(candidate.provider)
        except ValueError:
            continue
        scopes.add((provider, candidate.runtime))
        if candidate.runtime is None and provider in OPENAI_COMPATIBLE_KEY_POOL_PROVIDERS:
            scopes.add((ProviderEnum.OPENAI, None))
    return scopes


def _catalog_state(value):
    if value is None:
        return None
    return CatalogCallabilityState(
        value.uuid,
        value.status,
        value.visibility,
        value.domain,
        value.provider,
        value.provider_model_name,
        value.pricing_uuid,
    )


def _pricing_state(value):
    if value is None:
        return None
    return PricingCallabilityState(
        value.uuid,
        value.status,
        value.domain,
        value.company_uuid,
        value.effective_from,
        value.effective_to,
    )


def _pool_state(value):
    if value is None:
        return None
    return PoolCallabilityState(
        value.uuid,
        value.status,
        value.provider,
        value.runtime,
    )


def _key_state(value):
    return PoolKeyCallabilityState(
        value.status,
        value.provider,
        value.runtime,
    )


def _assignment_state(value):
    if value is None:
        return None
    return AssignmentCallabilityState(
        value.status,
        value.effective_from,
        value.effective_to,
    )


__all__ = ["ModelCallabilityService"]
