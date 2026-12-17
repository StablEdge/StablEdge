"""Pure callability and visibility policy shared by list and runtime."""

from stabledge_mh.config.constants import (
    API_POOL_STATUS_ACTIVE,
    PUBLIC_CATALOG_STATUS_ACTIVE,
    PUBLIC_CATALOG_VISIBILITY,
    PUBLIC_LLM_DOMAIN,
)
from stabledge_mh.config.pricing_policy_constants import PRICING_POLICY_DEFAULT_STATUS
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
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.model_callability import (
    ModelCallabilityDecision,
    ModelCallabilityInput,
)
from stabledge_mh.services.pricing_policy_validation import validate_pricing_policy


class ModelCallabilityEvaluator:
    def evaluate(self, value: ModelCallabilityInput) -> ModelCallabilityDecision:
        reasons: list[Reason] = []
        if value.config_status != "active":
            reasons.append(Reason.CONFIG_INACTIVE)
        self._catalog(value, reasons)
        self._pricing(value, reasons)
        self._policy(value, reasons)
        if value.api_pool_uuid:
            self._dedicated(value, reasons)
            route = CredentialRoute.DEDICATED_POOL
        else:
            self._public_credential(value, reasons)
            route = CredentialRoute.PROVIDER_KEY
        visibility_only = {Reason.CATALOG_NOT_PUBLIC}
        callable_reasons = [reason for reason in reasons if reason not in visibility_only]
        callable_value = not callable_reasons
        visible = callable_value and Reason.CATALOG_NOT_PUBLIC not in reasons
        return ModelCallabilityDecision(
            model_id=value.model_id,
            callable=callable_value,
            visible=visible,
            credential_route=route if callable_value else CredentialRoute.NONE,
            reasons=tuple(reasons),
            evaluated_at_utc=value.at_utc,
        )

    @staticmethod
    def _catalog(value: ModelCallabilityInput, reasons: list[Reason]) -> None:
        catalog = value.catalog
        if catalog is None:
            reasons.append(Reason.CATALOG_MISSING)
            return
        if catalog.status != PUBLIC_CATALOG_STATUS_ACTIVE:
            reasons.append(Reason.CATALOG_INACTIVE)
        if catalog.visibility != PUBLIC_CATALOG_VISIBILITY:
            reasons.append(Reason.CATALOG_NOT_PUBLIC)
        if catalog.domain != PUBLIC_LLM_DOMAIN or catalog.provider != value.provider:
            reasons.append(Reason.CATALOG_SCOPE_MISMATCH)

    @staticmethod
    def _pricing(value: ModelCallabilityInput, reasons: list[Reason]) -> None:
        pricing = value.pricing
        if pricing is None:
            reasons.append(Reason.PRICING_MISSING)
            return
        if pricing.status != "active":
            reasons.append(Reason.PRICING_INACTIVE)
        if (pricing.effective_from is not None and pricing.effective_from > value.at_utc) or (
            pricing.effective_to is not None and pricing.effective_to <= value.at_utc
        ):
            reasons.append(Reason.PRICING_NOT_EFFECTIVE)
        principal_company = value.principal.company_uuid
        if (
            pricing.domain != PUBLIC_LLM_DOMAIN
            or pricing.uuid != value.pricing_uuid
            or (
                pricing.company_uuid is not None
                and (not value.principal.authenticated or pricing.company_uuid != principal_company)
            )
        ):
            reasons.append(Reason.PRICING_SCOPE_MISMATCH)

    @staticmethod
    def _policy(value: ModelCallabilityInput, reasons: list[Reason]) -> None:
        policy = value.policy
        if policy is None or policy.status != PRICING_POLICY_DEFAULT_STATUS:
            return
        try:
            validate_pricing_policy(policy)
        except (ValidationException, ValueError, KeyError):
            reasons.append(Reason.POLICY_INVALID_ACTIVE)

    @staticmethod
    def _public_credential(value: ModelCallabilityInput, reasons: list[Reason]) -> None:
        scope = (value.provider, value.runtime)
        if scope in value.provider_credential_scopes:
            return
        try:
            provider = ProviderEnum(value.provider)
        except ValueError:
            reasons.append(Reason.PROVIDER_CREDENTIAL_UNAVAILABLE)
            return
        legacy_fallback = (
            value.runtime is None
            and provider in OPENAI_COMPATIBLE_KEY_POOL_PROVIDERS
            and provider != ProviderEnum.OPENAI
            and (ProviderEnum.OPENAI.value, None) in value.provider_credential_scopes
        )
        if not legacy_fallback:
            reasons.append(Reason.PROVIDER_CREDENTIAL_UNAVAILABLE)

    @staticmethod
    def _dedicated(value: ModelCallabilityInput, reasons: list[Reason]) -> None:
        if not value.principal.authenticated or not value.principal.company_uuid:
            reasons.append(Reason.AUTHENTICATED_COMPANY_REQUIRED)
        pool = value.pool
        if pool is None:
            reasons.append(Reason.POOL_MISSING)
            return
        if pool.status != API_POOL_STATUS_ACTIVE:
            reasons.append(Reason.POOL_INACTIVE)
        if pool.provider != value.provider or (pool.runtime or None) != (value.runtime or None):
            reasons.append(Reason.POOL_SCOPE_MISMATCH)
        assignment = value.assignment
        if assignment is None:
            reasons.append(Reason.ASSIGNMENT_MISSING)
        elif assignment.status != API_POOL_STATUS_ACTIVE:
            reasons.append(Reason.ASSIGNMENT_INACTIVE)
        elif (
            assignment.effective_from is not None and assignment.effective_from > value.at_utc
        ) or (assignment.effective_to is not None and assignment.effective_to <= value.at_utc):
            reasons.append(Reason.ASSIGNMENT_NOT_EFFECTIVE)
        active_keys = [key for key in value.pool_keys if key.status == API_POOL_STATUS_ACTIVE]
        if not active_keys:
            reasons.append(Reason.POOL_KEY_UNAVAILABLE)
        elif any(
            key.provider != pool.provider or (key.runtime or None) != (pool.runtime or None)
            for key in active_keys
        ):
            reasons.append(Reason.POOL_KEY_SCOPE_MISMATCH)


__all__ = ["ModelCallabilityEvaluator"]
