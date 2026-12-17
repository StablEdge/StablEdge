"""User-side pricing calculator for LLM text calls.

The text domain records one row per successful Chat / Messages /
Responses call in ``llm_text_usage``. This calculator is the only
place that turns normalized token usage into a monetary amount so the
three application services do not drift in their billing semantics.

Price-axis selection and tier / variant override merging live in
:mod:`app.services.text_pricing_rules`; key-name constants live in
:mod:`app.services.text_pricing_keys`. This module focuses on the
calculation flow (domain validation, quantity extraction, amount
multiplication, breakdown/snapshot composition).
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Mapping

from stabledge_mh.domain.exceptions.configuration_exception import ConfigurationException
from stabledge_mh.repo.pricing_policy_repository import PricingPolicyRepository
from stabledge_mh.repo.pricing_repository import PricingRecord, PricingRepository
from stabledge_mh.services.llm_cost_pricing import (
    CostTokenPricing,
    apply_cost_price_overrides,
)
from stabledge_mh.services.pricing_policy_runtime import (
    ContextTokenEstimator,
    PricingPolicyResolution,
    resolve_context_gradient,
    resolve_pricing_policy,
)
from stabledge_mh.services.pricing_policy_validation_context import build_validation_context
from stabledge_mh.services.pricing_rule_window import is_pricing_rule_active_at
from stabledge_mh.services.text_pricing_breakdown import (
    project_user_usage,
    user_breakdown_line,
)
from stabledge_mh.services.text_pricing_cache_ttl import (
    USAGE_NUMBER_CACHE_CREATION_1H,
    USAGE_NUMBER_CACHE_CREATION_5M,
    resolve_cache_creation_1h_price,
    split_cache_creation,
)
from stabledge_mh.services.text_pricing_cost import CostComputation, compute_cost_amount
from stabledge_mh.services.text_pricing_keys import (
    BILLING_STRATEGY_KEY_STRATEGY_SCALAR,
    BILLING_STRATEGY_KEY_TOKENS_MULTIPLIER,
    BILLING_STRATEGY_KEY_TOKENS_PRICE_ADJUSTMENT_PERCENT,
    EFFECTIVE_PRICE_KEY_CACHE_CREATION,
    EFFECTIVE_PRICE_KEY_CACHE_CREATION_1H,
    EFFECTIVE_PRICE_KEY_CACHE_READ,
    EFFECTIVE_PRICE_KEY_CACHE_STORAGE,
    EFFECTIVE_PRICE_KEY_INPUT,
    EFFECTIVE_PRICE_KEY_OUTPUT,
    EFFECTIVE_PRICE_KEY_THOUGHTS,
    EFFECTIVE_PRICE_KEY_TOTAL,
    PRICING_RESPONSE_KEY_BILLING_STRATEGY,
    USAGE_BILLING_VARIANT_KEY,
    USAGE_INPUT_INCLUDES_CACHE_KEY,
    USAGE_MODE_KEY,
)
from stabledge_mh.services.text_pricing_rules import resolve_effective_prices

logger = logging.getLogger("model_hub.text_pricing_calculator")
# Dedicated child for cost-side billing emissions. Cost numbers carry
# operationally sensitive margin information and are intentionally
# **not** part of the public ``/v1/messages`` contract; routing them
# through a separate logger lets operators silence the cost stream
# (e.g. by raising its level to WARNING) without losing the user-side
# audit trail emitted on the parent logger above.
_cost_logger = logging.getLogger("model_hub.text_pricing_calculator.cost")

_LLM_DOMAIN = "llm"
_PER_TOKEN = "per_token"
_PER_MILLION = Decimal("1000000")
_ZERO = Decimal("0")
_ONE = Decimal("1")
_ONE_HUNDRED = Decimal("100")


@dataclass(slots=True, frozen=True)
class TextPricingComputation:
    """Dual-ledger pricing result for one successful text call.

    The user side (``amount`` / ``currency`` / ``breakdown`` / ``snapshot``
    / ``user_usage``) is the **public contract** exposed via
    ``/v1/messages`` and used by downstream services to record user-side
    usage. The cost side (``cost_amount`` / ``cost_currency`` /
    ``cost_breakdown``) is the **internal contract** used by the usage
    ledger and not exposed to API callers in this iteration. The
    response projection in
    :mod:`app.application.services.messages_application_service`
    intentionally omits the cost-side fields.

    :ivar amount: user-side amount.
    :ivar currency: user-side currency (copied from ``pricing.currency``).
    :ivar pricing_uuid: ``pricing.uuid`` rule reference.
    :ivar breakdown: per-axis user-side line ``{actual_tokens,
        user_tokens, price_per_million_tokens, amount}``.
    :ivar snapshot: audit blob including the strategy scalar and
        provider-actual usage numbers.
    :ivar user_usage: five-axis multiplied token projection persisted as
        ``llm_text_usage.user_usage`` and returned under
        ``response.pricing.user_usage``.
    :ivar cost_amount: cost-side amount; defaults to ``Decimal('0')``
        when the model has no cost pricing configured.
    :ivar cost_currency: cost-side currency or ``None`` when unset.
    :ivar cost_breakdown: per-axis cost-side line; empty dict when no
        cost pricing was configured.
    """

    amount: Decimal
    currency: str
    pricing_uuid: str
    breakdown: dict[str, Any] = field(default_factory=dict)
    snapshot: dict[str, Any] = field(default_factory=dict)
    user_usage: dict[str, str] = field(default_factory=dict)
    cost_amount: Decimal = Decimal("0")
    cost_currency: str | None = None
    cost_breakdown: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True, frozen=True)
class TextPricingRequestContext:
    """Request-locked base rule and policy selection shared by both ledgers."""

    rule: PricingRecord
    policy: PricingPolicyResolution
    tokens_multiplier: Decimal = Decimal("1")


class TextPricingCalculator:
    """Resolve ``pricing`` rows and compute text-call user amounts.

    Strict mode is intentional: when a model lacks ``model_config.pricing_uuid``
    or points at an inactive / incompatible
    rule, the service refuses the request before calling the upstream provider.
    That keeps misconfigured models from producing unbillable traffic.
    """

    def __init__(
        self,
        pricing_repository: PricingRepository,
        pricing_policy_repository: PricingPolicyRepository | None = None,
        context_token_estimator: ContextTokenEstimator | None = None,
    ) -> None:
        self._pricing_repository = pricing_repository
        self._pricing_policy_repository = pricing_policy_repository
        self._context_token_estimator = context_token_estimator

    async def prepare_request(
        self,
        *,
        pricing_uuid: str | None,
        model_id: str,
        provider: str,
        provider_model: str,
        billing_at_utc: datetime,
        context_payload: Mapping[str, Any],
        context_tier_id: str | None = None,
        tokens_multiplier: Decimal | None = None,
        model_max_context_tokens: int | None = None,
        cost_token_pricing: CostTokenPricing | None = None,
    ) -> TextPricingRequestContext:
        if context_tier_id is not None:
            raise ConfigurationException(
                "context_tier_id is selected automatically and cannot be provided"
            )
        rule = await self.ensure_billable(
            pricing_uuid=pricing_uuid,
            model_id=model_id,
            provider=provider,
            provider_model=provider_model,
            at_utc=billing_at_utc,
        )
        policy = (
            await self._pricing_policy_repository.get_by_model_id(model_id)
            if self._pricing_policy_repository is not None
            else None
        )
        resolution = resolve_pricing_policy(
            policy,
            billing_at_utc=billing_at_utc,
            context_payload=context_payload,
            estimator=self._context_token_estimator,
            validation_context=build_validation_context(
                rule,
                model_max_context_tokens=model_max_context_tokens,
                cost=cost_token_pricing,
            ),
        )
        locked_multiplier = _coerce_strategy_decimal(
            tokens_multiplier,
            default=_ONE,
        )
        return TextPricingRequestContext(
            rule=rule,
            policy=resolution,
            tokens_multiplier=locked_multiplier,
        )

    async def ensure_billable(
        self,
        *,
        pricing_uuid: str | None,
        model_id: str,
        provider: str,
        provider_model: str,
        at_utc: datetime | None = None,
    ) -> PricingRecord:
        """Return the active LLM per-token rule or raise ``CONFIG_ERROR``."""

        if pricing_uuid is None:
            logger.error(
                "text billing pricing_uuid_missing model_id=%s provider=%s provider_model=%s",
                model_id,
                provider,
                provider_model,
            )
            raise ConfigurationException(f"billing is not configured for model_id={model_id!r}")

        rule = await self._pricing_repository.get_by_uuid(pricing_uuid)
        if rule is None:
            logger.error(
                "text billing pricing_not_found pricing_uuid=%s model_id=%s provider=%s provider_model=%s",
                pricing_uuid,
                model_id,
                provider,
                provider_model,
            )
            raise ConfigurationException(
                f"billing pricing rule not found for model_id={model_id!r}"
            )

        billing_at_utc = at_utc or datetime.now(timezone.utc)
        reason = _pricing_rule_problem(rule, billing_at_utc)
        if reason is not None:
            logger.error(
                "text billing pricing_rule_invalid reason=%s pricing_uuid=%s plan_code=%s "
                "model_id=%s provider=%s provider_model=%s",
                reason,
                rule.uuid,
                rule.plan_code,
                model_id,
                provider,
                provider_model,
            )
            raise ConfigurationException(
                f"billing pricing rule is not usable for model_id={model_id!r}"
            )

        return rule

    async def compute(
        self,
        *,
        pricing_uuid: str | None,
        model_id: str,
        provider: str,
        provider_model: str,
        usage: Mapping[str, Any],
        tokens_multiplier: Decimal | None = None,
        tokens_price_adjustment_percent: Decimal | None = None,
        cost_token_pricing: CostTokenPricing | None = None,
        at_utc: datetime | None = None,
        request_context: TextPricingRequestContext | None = None,
    ) -> TextPricingComputation:
        """Compute both the user-side and cost-side billing for one call.

        ``tokens_multiplier`` and ``tokens_price_adjustment_percent``
        are the per-LLM-model billing strategy promoted to dedicated
        columns by migration 019. The user-side per-line amount is
        ``user_tokens × adjusted_price / 1e6`` where
        ``user_tokens = actual_tokens × multiplier`` and
        ``adjusted_price = base_price × (1 + percent / 100)``.

        ``cost_token_pricing`` is the parsed cost-side rate sheet
        (migration 021). When supplied, the result additionally carries
        ``cost_amount`` / ``cost_currency`` / ``cost_breakdown`` for
        the application service to persist into ``llm_text_usage``
        (cost-side ledger). ``None`` means the model has no cost pricing
        configured — the user-side computation runs unchanged.

        All strategy / cost arguments default to the identity values so
        callers that have not been updated to forward them keep
        producing the previous user-side billable amounts unchanged.
        """

        rule = (
            request_context.rule
            if request_context is not None
            else (
                await self.ensure_billable(
                    pricing_uuid=pricing_uuid,
                    model_id=model_id,
                    provider=provider,
                    provider_model=provider_model,
                    at_utc=at_utc,
                )
            )
        )
        policy = request_context.policy if request_context is not None else None

        strategy_multiplier, strategy_adjustment = _resolve_billing_strategy(
            tokens_multiplier, tokens_price_adjustment_percent
        )
        if request_context is not None:
            strategy_multiplier = request_context.tokens_multiplier
        strategy_scalar = _strategy_scalar(strategy_multiplier, strategy_adjustment)
        usage_numbers = _extract_usage_numbers(usage)
        raw_context_tokens = _decimal_int(
            usage.get("pricing_context_tokens", usage_numbers["input_tokens"])
        )
        # Recorded in the snapshot for audit only; the tier is picked on the
        # actual input context (``threshold_basis = input_context_tokens``).
        adjusted_context_tokens = raw_context_tokens * strategy_multiplier
        if policy is not None:
            policy = resolve_context_gradient(
                policy,
                input_context_tokens=raw_context_tokens,
            )
        user_override_chain: list[str] = []
        prices = _required_axis_prices(
            rule,
            usage,
            usage_numbers,
            model_id,
            policy,
            user_override_chain,
        )

        user_amounts = _compute_user_amounts(prices, usage_numbers, strategy_scalar)
        if EFFECTIVE_PRICE_KEY_TOTAL in prices:
            user_amounts[EFFECTIVE_PRICE_KEY_TOTAL] = _amount(
                prices[EFFECTIVE_PRICE_KEY_TOTAL],
                usage_numbers["total_tokens"],
                strategy_scalar,
            )
        total = sum(user_amounts.values(), _ZERO)
        breakdown = _build_user_breakdown(
            prices, usage_numbers, user_amounts, strategy_multiplier, strategy_adjustment
        )
        if EFFECTIVE_PRICE_KEY_TOTAL in prices:
            breakdown[EFFECTIVE_PRICE_KEY_TOTAL] = user_breakdown_line(
                actual_tokens=usage_numbers["total_tokens"],
                multiplier=strategy_multiplier,
                price_per_million=(
                    prices[EFFECTIVE_PRICE_KEY_TOTAL] * (_ONE + strategy_adjustment / _ONE_HUNDRED)
                ),
                amount=user_amounts[EFFECTIVE_PRICE_KEY_TOTAL],
            )
        user_usage = project_user_usage(usage_numbers, strategy_multiplier)
        effective_cost_pricing = apply_cost_price_overrides(
            cost_token_pricing,
            policy.cost_prices if policy is not None else None,
        )
        cost = compute_cost_amount(effective_cost_pricing, usage_numbers)

        snapshot = _build_snapshot(
            rule=rule,
            model_id=model_id,
            provider=provider,
            provider_model=provider_model,
            usage_numbers=usage_numbers,
            prices=prices,
            strategy_multiplier=strategy_multiplier,
            strategy_adjustment=strategy_adjustment,
            strategy_scalar=strategy_scalar,
            cost=cost,
            policy=policy,
            billing_variant=_billing_variant(usage),
            user_override_chain=user_override_chain,
            raw_context_tokens=raw_context_tokens,
            adjusted_context_tokens=adjusted_context_tokens,
        )

        _log_billing(
            model_id=model_id,
            provider=provider,
            provider_model=provider_model,
            rule=rule,
            usage_numbers=usage_numbers,
            user_total=total,
            cost=cost,
        )

        return TextPricingComputation(
            amount=total,
            currency=rule.currency,
            pricing_uuid=rule.uuid,
            breakdown=breakdown,
            snapshot=snapshot,
            user_usage=user_usage,
            cost_amount=cost.amount,
            cost_currency=cost.currency,
            cost_breakdown=cost.breakdown,
        )


def _pricing_rule_problem(rule: PricingRecord, at_utc: datetime) -> str | None:
    if rule.domain != _LLM_DOMAIN:
        return "domain_not_llm"
    if rule.pricing_mode != _PER_TOKEN:
        return "pricing_mode_not_per_token"
    if rule.status != "active":
        return "status_not_active"
    if not is_pricing_rule_active_at(rule, at_utc):
        return "outside_effective_window"
    return None


def _extract_usage_numbers(usage: Mapping[str, Any]) -> dict[str, Decimal]:
    input_tokens = _decimal_int(usage.get("input_tokens"))
    output_tokens = _decimal_int(usage.get("output_tokens"))
    reasoning_tokens = _usage_reasoning_tokens(usage)
    cache_creation = _decimal_int(
        usage.get("cache_creation_input_tokens")
        or usage.get("cache_creation_tokens")
        or usage.get("cache_write_input_tokens")
    )
    cache_read = _decimal_int(
        usage.get("cache_read_input_tokens")
        or usage.get("cached_input_tokens")
        or usage.get("cached_tokens")
        or _nested_get(usage, "input_tokens_details", "cached_tokens")
    )
    cache_storage = _decimal_quantity(
        usage.get("cache_storage_token_hours")
        or usage.get("cache_storage_mtok_hours")
        or usage.get("cache_storage_tokens_hours")
    )
    total_tokens = _decimal_int(usage.get("total_tokens"))
    if "total_tokens" not in usage:
        total_tokens = input_tokens + output_tokens

    input_includes_cache = bool(usage.get(USAGE_INPUT_INCLUDES_CACHE_KEY))
    billable_input = input_tokens
    if input_includes_cache:
        billable_input = max(_ZERO, input_tokens - cache_creation - cache_read)
    billable_output = max(_ZERO, output_tokens - reasoning_tokens)

    return {
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "billable_input_tokens": billable_input,
        "billable_output_tokens": billable_output,
        "reasoning_tokens": reasoning_tokens,
        "cache_creation_input_tokens": cache_creation,
        **split_cache_creation(usage, cache_creation),
        "cache_read_input_tokens": cache_read,
        "cache_storage_token_hours": cache_storage,
        "total_tokens": total_tokens,
    }


def llm_raw_usage_token_columns(usage: Mapping[str, Any]) -> dict[str, int]:
    """
    Map provider ``usage`` (raw or normalized) into denormalized token columns
    for ``llm_text_usage``.

    Input-side prompt cache is split into Anthropic/OpenAI-compatible
    ``cache_creation_input_tokens`` vs ``cache_read_input_tokens`` (same names
    as common provider payloads). ``raw_usage`` retains the full JSON.
    """

    nums = _extract_usage_numbers(usage)
    return {
        "input_tokens": int(nums["input_tokens"]),
        "output_tokens": int(nums["output_tokens"]),
        "cache_creation_input_tokens": int(nums["cache_creation_input_tokens"]),
        "cache_read_input_tokens": int(nums["cache_read_input_tokens"]),
        "reasoning_tokens": int(nums["reasoning_tokens"]),
        USAGE_NUMBER_CACHE_CREATION_1H: int(nums[USAGE_NUMBER_CACHE_CREATION_1H]),
    }


def _nested_get(mapping: Mapping[str, Any], key: str, nested_key: str) -> Any:
    value = mapping.get(key)
    if isinstance(value, Mapping):
        return value.get(nested_key)
    return None


def _usage_reasoning_tokens(usage: Mapping[str, Any]) -> Decimal:
    for key in ("reasoning_tokens", "thinking_tokens", "thoughts_tokens"):
        value = usage.get(key)
        if value is not None:
            return _decimal_int(value)
    for parent_key in ("output_tokens_details", "completion_tokens_details"):
        details = usage.get(parent_key)
        if not isinstance(details, Mapping):
            continue
        for key in ("reasoning_tokens", "thinking_tokens", "thoughts_tokens"):
            value = details.get(key)
            if value is not None:
                return _decimal_int(value)
    return _ZERO


def _decimal_int(value: Any) -> Decimal:
    try:
        number = int(value or 0)
    except (TypeError, ValueError):
        number = 0
    return Decimal(max(0, number))


def _decimal_quantity(value: Any) -> Decimal:
    try:
        number = Decimal(str(value or 0))
    except Exception:
        return _ZERO
    return max(_ZERO, number)


def _required_price(
    value: Decimal | None,
    *,
    quantity: Decimal,
    field_name: str,
    rule: PricingRecord,
    model_id: str,
) -> Decimal:
    if quantity <= 0:
        return _ZERO
    if value is None:
        logger.error(
            "text billing price_missing field=%s pricing_uuid=%s plan_code=%s model_id=%s quantity=%s",
            field_name,
            rule.uuid,
            rule.plan_code,
            model_id,
            quantity,
        )
        raise ConfigurationException(
            f"billing price field {field_name!r} is missing for model_id={model_id!r}"
        )
    return Decimal(value)


def _amount(
    price_per_million: Decimal,
    tokens: Decimal,
    strategy_scalar: Decimal = _ONE,
) -> Decimal:
    """Compute one line's amount including the per-model billing strategy.

    The strategy scalar collapses ``tokens_multiplier`` and the
    ``(1 + adjustment_percent / 100)`` factor into a single ``Decimal``
    so each line gets the same multiplicative treatment without the
    caller juggling two extra arguments. ``strategy_scalar=Decimal('1')``
    is the no-op identity, matching legacy callers that did not pass
    the strategy.
    """

    if tokens <= 0 or price_per_million <= 0:
        return _ZERO
    return (price_per_million * tokens * strategy_scalar) / _PER_MILLION


def _resolve_billing_strategy(
    tokens_multiplier: Decimal | None,
    tokens_price_adjustment_percent: Decimal | None,
) -> tuple[Decimal, Decimal]:
    """Normalise the per-model billing strategy inputs.

    Callers may legitimately pass ``None`` (e.g. tests, internal
    callers that have not been updated yet) or a ``float``-as-``Decimal``
    that needs to be re-wrapped. We convert defensively so the
    downstream math operates on real ``Decimal`` instances and the
    identity values are surfaced to the snapshot exactly as
    ``Decimal('1')`` / ``Decimal('0')`` when the caller did not
    override them.
    """

    multiplier = _coerce_strategy_decimal(tokens_multiplier, default=_ONE)
    adjustment = _coerce_strategy_decimal(tokens_price_adjustment_percent, default=_ZERO)
    return multiplier, adjustment


def _coerce_strategy_decimal(value: Decimal | None, *, default: Decimal) -> Decimal:
    if value is None:
        return default
    if isinstance(value, Decimal):
        return value
    return Decimal(str(value))


def _strategy_scalar(multiplier: Decimal, adjustment_percent: Decimal) -> Decimal:
    """Collapse ``times × (1 + pct/100)`` into a single ``Decimal``."""

    adjustment_factor = _ONE + (adjustment_percent / _ONE_HUNDRED)
    return multiplier * adjustment_factor


# ---------------------------------------------------------------------------
# Helpers split out of ``compute`` so the public method stays readable.
# ---------------------------------------------------------------------------
# These functions are deliberately module-private (and tested through
# the calculator end-to-end). Keeping them grouped at the bottom of the
# file lets a reader skim ``compute`` for the high-level data flow
# without losing context on the arithmetic.


# Axis mapping shared by ``_required_axis_prices`` and the breakdown /
# amount helpers. The triple is ``(effective_price_key, usage_axis_key,
# pricing_field_name)`` where ``pricing_field_name`` is the human-
# readable field name surfaced inside ``ConfigurationException`` when
# the price is missing.
_USER_AXES: tuple[tuple[str, str, str], ...] = (
    (
        EFFECTIVE_PRICE_KEY_INPUT,
        "billable_input_tokens",
        "price_per_million_input_tokens",
    ),
    (
        EFFECTIVE_PRICE_KEY_OUTPUT,
        "billable_output_tokens",
        "price_per_million_output_tokens",
    ),
    (
        EFFECTIVE_PRICE_KEY_THOUGHTS,
        "reasoning_tokens",
        "price_per_million_thoughts_tokens",
    ),
    (
        # Only the non-1h part of the write; the 1h part is the optional
        # axis below. Without an upstream split this is the total.
        EFFECTIVE_PRICE_KEY_CACHE_CREATION,
        USAGE_NUMBER_CACHE_CREATION_5M,
        "price_per_million_cache_creation_input_tokens",
    ),
    (
        EFFECTIVE_PRICE_KEY_CACHE_READ,
        "cache_read_input_tokens",
        "price_per_million_cache_read_input_tokens",
    ),
    (
        EFFECTIVE_PRICE_KEY_CACHE_STORAGE,
        "cache_storage_token_hours",
        "cache storage token-hour price",
    ),
)


# Mapping from ``_USER_AXES`` effective-price key to the legacy
# breakdown JSON key used in the response shape. Kept stable to avoid
# breaking downstream consumers that match on these field names.
_USER_BREAKDOWN_KEYS: dict[str, str] = {
    EFFECTIVE_PRICE_KEY_INPUT: "input",
    EFFECTIVE_PRICE_KEY_OUTPUT: "output",
    EFFECTIVE_PRICE_KEY_THOUGHTS: "thoughts",
    EFFECTIVE_PRICE_KEY_CACHE_CREATION: "cache_creation_input",
    EFFECTIVE_PRICE_KEY_CACHE_READ: "cache_read_input",
    EFFECTIVE_PRICE_KEY_CACHE_STORAGE: "cache_storage_token_hours",
    EFFECTIVE_PRICE_KEY_CACHE_CREATION_1H: "cache_creation_1h_input",
}

# Axes priced (and shown in the breakdown) only when the call used them.
_OPTIONAL_USER_AXES: tuple[tuple[str, str], ...] = (
    (EFFECTIVE_PRICE_KEY_CACHE_CREATION_1H, USAGE_NUMBER_CACHE_CREATION_1H),
)


def _priced_axes(prices: Mapping[str, Decimal]) -> tuple[tuple[str, str], ...]:
    """``(price_key, usage_key)`` pairs to bill: the fixed axes plus used optional ones."""

    fixed = tuple((price_key, usage_key) for price_key, usage_key, _ in _USER_AXES)
    return fixed + tuple(axis for axis in _OPTIONAL_USER_AXES if axis[0] in prices)


def _required_axis_prices(
    rule: PricingRecord,
    usage: Mapping[str, Any],
    usage_numbers: Mapping[str, Decimal],
    model_id: str,
    policy: PricingPolicyResolution | None,
    trace: list[str],
) -> dict[str, Decimal]:
    """Resolve and validate the per-axis effective prices for one call."""

    effective_prices = resolve_effective_prices(
        rule,
        usage,
        usage_numbers,
        policy.user_prices if policy is not None else None,
        trace=trace,
        policy_stages=_policy_user_stages(policy),
    )
    prices: dict[str, Decimal] = {}
    for price_key, usage_key, field_name in _USER_AXES:
        prices[price_key] = _required_price(
            effective_prices[price_key],
            quantity=usage_numbers[usage_key],
            field_name=field_name,
            rule=rule,
            model_id=model_id,
        )
    one_hour = usage_numbers[USAGE_NUMBER_CACHE_CREATION_1H]
    if one_hour > 0:
        prices[EFFECTIVE_PRICE_KEY_CACHE_CREATION_1H] = resolve_cache_creation_1h_price(
            effective_prices, quantity=one_hour, rule=rule, model_id=model_id
        )
    if policy is not None and policy.user_prices.total is not None:
        prices[EFFECTIVE_PRICE_KEY_TOTAL] = Decimal(policy.user_prices.total)
    return prices


def _compute_user_amounts(
    prices: Mapping[str, Decimal],
    usage_numbers: Mapping[str, Decimal],
    strategy_scalar: Decimal,
) -> dict[str, Decimal]:
    """Compute per-axis user-side amounts after applying the strategy scalar."""

    amounts: dict[str, Decimal] = {}
    for price_key, usage_key in _priced_axes(prices):
        amounts[price_key] = _amount(prices[price_key], usage_numbers[usage_key], strategy_scalar)
    return amounts


def _build_user_breakdown(
    prices: Mapping[str, Decimal],
    usage_numbers: Mapping[str, Decimal],
    user_amounts: Mapping[str, Decimal],
    strategy_multiplier: Decimal,
    strategy_adjustment: Decimal,
) -> dict[str, dict[str, str]]:
    """Compose the user-side breakdown lines keyed by their public name.

    ``price_per_million_tokens`` in each line is the **adjusted** unit
    price (``base × (1 + adjustment% / 100)``) so that downstream
    consumers can verify ``amount = user_tokens × price / 1e6`` without
    needing the billing-strategy block.
    """

    adjustment_factor = _ONE + (strategy_adjustment / _ONE_HUNDRED)
    breakdown: dict[str, dict[str, str]] = {}
    for price_key, usage_key in _priced_axes(prices):
        adjusted_price = prices[price_key] * adjustment_factor
        breakdown[_USER_BREAKDOWN_KEYS[price_key]] = user_breakdown_line(
            actual_tokens=usage_numbers[usage_key],
            multiplier=strategy_multiplier,
            price_per_million=adjusted_price,
            amount=user_amounts[price_key],
        )
    return breakdown


def _build_snapshot(
    *,
    rule: PricingRecord,
    model_id: str,
    provider: str,
    provider_model: str,
    usage_numbers: Mapping[str, Decimal],
    prices: Mapping[str, Decimal],
    strategy_multiplier: Decimal,
    strategy_adjustment: Decimal,
    strategy_scalar: Decimal,
    cost: CostComputation,
    policy: PricingPolicyResolution | None,
    billing_variant: str | None,
    user_override_chain: list[str],
    raw_context_tokens: Decimal,
    adjusted_context_tokens: Decimal,
) -> dict[str, Any]:
    """Audit blob used by snapshot/log consumers; mixes both ledger sides."""

    return {
        "pricing_uuid": rule.uuid,
        "plan_code": rule.plan_code,
        "plan_name": rule.plan_name,
        "pricing_mode": rule.pricing_mode,
        "currency": rule.currency,
        "model_id": model_id,
        "provider": provider,
        "provider_model": provider_model,
        "usage": {key: str(value) for key, value in usage_numbers.items()},
        "effective_prices": {key: str(value) for key, value in prices.items()},
        "extra_config": dict(rule.extra_config),
        # Per-model sell-side billing strategy applied to every user-side
        # line. The scalar is captured separately so reconcilers can
        # re-derive ``billable = sum(pre_strategy_line) × strategy_scalar``
        # without re-running the calculator. Key reuses the response
        # constant so :func:`messages_application_service._pricing_response`
        # can pluck this sub-tree by the same name without an alias map.
        PRICING_RESPONSE_KEY_BILLING_STRATEGY: {
            BILLING_STRATEGY_KEY_TOKENS_MULTIPLIER: str(strategy_multiplier),
            BILLING_STRATEGY_KEY_TOKENS_PRICE_ADJUSTMENT_PERCENT: str(strategy_adjustment),
            BILLING_STRATEGY_KEY_STRATEGY_SCALAR: str(strategy_scalar),
        },
        # Cost-side projection lives alongside the user-side audit blob
        # so a single snapshot can answer both reconciliation questions.
        # Not exposed to API callers (the response projection in
        # messages_application_service strips this).
        "cost": {
            "amount": str(cost.amount),
            "currency": cost.currency,
            "breakdown": cost.breakdown,
        },
        "pricing_policy": {
            "present": policy.policy_present if policy is not None else False,
            "revision": policy.policy_revision if policy is not None else 0,
            "timezone": policy.policy_timezone if policy is not None else "UTC",
            "billing_at_utc": (policy.billing_at_utc.isoformat() if policy is not None else None),
            "local_at": policy.local_at.isoformat() if policy is not None else None,
            "band_id": policy.band_id if policy is not None else None,
            "requested_context_tier_id": (
                policy.requested_context_tier_id if policy is not None else None
            ),
            "context_tier_id": (policy.context_tier_id if policy is not None else None),
            "context_gradient_band_id": (policy.context_tier_id if policy is not None else None),
            "context_gradient_max_tokens": (
                policy.max_context_tokens if policy is not None else None
            ),
            "raw_context_tokens": str(raw_context_tokens),
            "adjusted_context_tokens": str(adjusted_context_tokens),
            "estimated_context_tokens": (
                policy.estimated_context_tokens if policy is not None else None
            ),
            "billing_variant": billing_variant,
            "user_override_chain": user_override_chain,
            "cost_override_chain": _policy_cost_stages(policy),
        },
    }


def _billing_variant(usage: Mapping[str, Any]) -> str | None:
    raw = usage.get(USAGE_BILLING_VARIANT_KEY, usage.get(USAGE_MODE_KEY))
    return raw.strip() if isinstance(raw, str) and raw.strip() else None


def _policy_user_stages(policy: PricingPolicyResolution | None) -> tuple[str, ...]:
    if policy is None:
        return ()
    stages: list[str] = []
    if policy.context_tier_id is not None:
        stages.append(f"context_gradient:{policy.context_tier_id}")
    if policy.band_id is not None:
        stages.append(f"time_band:{policy.band_id}")
    return tuple(stages)


def _policy_cost_stages(policy: PricingPolicyResolution | None) -> list[str]:
    return ["base", *_policy_user_stages(policy)]


def _log_billing(
    *,
    model_id: str,
    provider: str,
    provider_model: str,
    rule: PricingRecord,
    usage_numbers: Mapping[str, Decimal],
    user_total: Decimal,
    cost: CostComputation,
) -> None:
    """Emit dual-ledger billing logs on two separate loggers.

    User-side numbers go to the parent logger (audit trail; safe to
    consume by operations dashboards). Cost-side numbers go to a
    dedicated ``...calculator.cost`` child logger so operators can
    independently silence or route the cost stream — cost data is
    margin-sensitive and must never accidentally show up in user-
    facing dashboards aggregated off the main logger.
    """

    logger.info(
        "text billing computed model_id=%s provider=%s provider_model=%s "
        "pricing_uuid=%s user_amount=%s user_currency=%s input_tokens=%s "
        "output_tokens=%s reasoning_tokens=%s cache_creation_tokens=%s "
        "cache_read_tokens=%s",
        model_id,
        provider,
        provider_model,
        rule.uuid,
        user_total,
        rule.currency,
        usage_numbers["billable_input_tokens"],
        usage_numbers["billable_output_tokens"],
        usage_numbers["reasoning_tokens"],
        usage_numbers["cache_creation_input_tokens"],
        usage_numbers["cache_read_input_tokens"],
    )
    _cost_logger.debug(
        "text billing cost model_id=%s provider=%s pricing_uuid=%s cost_amount=%s cost_currency=%s",
        model_id,
        provider,
        rule.uuid,
        cost.amount,
        cost.currency,
    )
