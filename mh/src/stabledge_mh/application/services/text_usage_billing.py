"""Shared helpers for LLM usage billing across text endpoints.

After migration 021 the ledger is *dual*: the same row carries both a
cost-side line (``model_config.cost_token_pricing`` × actual provider
tokens) and a user-side line (``pricing`` × multiplied tokens × strategy
adjustment). The mapping into the persistence layer is:

* ``amount`` / ``currency``         <- ``billing.cost_amount`` / ``cost_currency``
* ``user_amount`` / ``user_currency`` <- ``billing.amount`` / ``currency``
* ``user_usage``                    <- ``billing.user_usage``

The flip is intentional: ``llm_text_usage.amount`` historically meant
"user-side amount" but the dual ledger now reserves the unadorned
columns for the cost side. Callers / response projections that need the
user-side figure read it from the ``user_*`` columns or directly from
the :class:`TextPricingComputation` returned here.
"""

from __future__ import annotations

import logging
from dataclasses import replace
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Mapping

from stabledge_mh.application.services.stream_truncation import is_pre_first_content_disconnect
from stabledge_mh.config.text_billing_snapshot_constants import (
    TEXT_BILLING_SNAPSHOT_EXTRA_CONFIG_KEY,
)
from stabledge_mh.repo.usage_billing_record_repository import UsageBillingRecordRepository
from stabledge_mh.services.model_registry_service import RegisteredModel
from stabledge_mh.services.text_billing_snapshot import (
    build_text_billing_snapshot,
    merge_usage_extra_config,
)
from stabledge_mh.services.text_pricing_calculator import (
    TextPricingCalculator,
    TextPricingComputation,
    TextPricingRequestContext,
)
from stabledge_mh.services.text_pricing_keys import (
    BILLING_STRATEGY_KEY_STRATEGY_SCALAR,
    BILLING_STRATEGY_KEY_TOKENS_MULTIPLIER,
    BILLING_STRATEGY_KEY_TOKENS_PRICE_ADJUSTMENT_PERCENT,
    PRICING_RESPONSE_KEY_AMOUNT,
    PRICING_RESPONSE_KEY_BILLING_STRATEGY,
    PRICING_RESPONSE_KEY_BREAKDOWN,
    PRICING_RESPONSE_KEY_CURRENCY,
    PRICING_RESPONSE_KEY_PRICING_UUID,
    PRICING_RESPONSE_KEY_USER_USAGE,
    USAGE_INPUT_INCLUDES_CACHE_KEY,
)

logger = logging.getLogger(__name__)

# 用户侧分项 breakdown 行里的金额键(见 ``user_breakdown_line``)。
USER_BREAKDOWN_LINE_KEY_AMOUNT = "amount"
_ZERO_AMOUNT = Decimal("0")

# 失败调用的用量行(P-019):``extra_config`` 里的标记。
USAGE_EXTRA_KEY_OUTCOME = "outcome"
USAGE_OUTCOME_FAILED = "failed"
USAGE_EXTRA_KEY_ERROR_CODE = "error_code"
_FAILED_USAGE_TOKEN_KEYS: tuple[str, ...] = ("total_tokens", "input_tokens", "output_tokens")


def zero_user_side_billing(billing: TextPricingComputation) -> TextPricingComputation:
    """返回用户侧金额全部置 0 的副本,成本侧与 token 投影原样保留。

    置 0 的字段:``amount``(落库 ``user_amount`` / ``pricing.amount`` /
    snapshot ``user_amount`` 的来源)以及 ``breakdown`` 每行的 ``amount``。
    ``user_usage``(token 投影)、单价、``cost_*`` 不动,便于成本观测与对账。
    """
    zeroed_breakdown: dict[str, Any] = {}
    for key, line in billing.breakdown.items():
        if isinstance(line, Mapping) and USER_BREAKDOWN_LINE_KEY_AMOUNT in line:
            zeroed_breakdown[key] = {
                **dict(line),
                USER_BREAKDOWN_LINE_KEY_AMOUNT: str(_ZERO_AMOUNT),
            }
        else:
            zeroed_breakdown[key] = line
    return replace(billing, amount=_ZERO_AMOUNT, breakdown=zeroed_breakdown)


def apply_pre_first_content_waiver(
    billing: TextPricingComputation | None,
    usage: Mapping[str, Any] | None,
) -> TextPricingComputation | None:
    """方案 A:usage 带 ``pre_first_content_disconnect`` 标记时把用户侧金额记 0。

    未命中(或 ``billing`` 为 ``None``)时原样返回,行为不变。
    """
    if billing is None or not is_pre_first_content_disconnect(usage):
        return billing
    return zero_user_side_billing(billing)


def capture_billing_at_utc() -> datetime:
    """Capture the timezone-aware UTC instant used for one request's billing."""

    return datetime.now(timezone.utc)


async def ensure_text_model_billable(
    *,
    calculator: TextPricingCalculator | None,
    model: RegisteredModel,
    billing_at_utc: datetime | None = None,
    context_payload: Mapping[str, Any] | None = None,
) -> TextPricingRequestContext | None:
    """Fail fast before an upstream call when strict billing is enabled."""

    if calculator is None:
        return None
    locked_at = billing_at_utc or capture_billing_at_utc()
    prepare = getattr(calculator, "prepare_request", None)
    if prepare is None:
        await calculator.ensure_billable(
            pricing_uuid=model.pricing_uuid,
            model_id=model.model_id,
            provider=model.provider.value,
            provider_model=model.provider_model_name,
            at_utc=locked_at,
        )
        return None
    return await prepare(
        pricing_uuid=model.pricing_uuid,
        model_id=model.model_id,
        provider=model.provider.value,
        provider_model=model.provider_model_name,
        billing_at_utc=locked_at,
        context_payload=context_payload or {},
        tokens_multiplier=model.tokens_multiplier,
        model_max_context_tokens=model.context_window_tokens,
        cost_token_pricing=model.cost_token_pricing,
    )


async def record_text_usage(
    *,
    repository: UsageBillingRecordRepository,
    calculator: TextPricingCalculator | None,
    trace_id: str,
    request_id: str,
    provider: str,
    model_id: str,
    model: RegisteredModel,
    usage: Mapping[str, Any],
    input_tokens_include_cache: bool | None = None,
    billing_at_utc: datetime | None = None,
    pricing_context: TextPricingRequestContext | None = None,
    extra_config: Mapping[str, Any] | None = None,
    waive_user_side: bool = False,
) -> TextPricingComputation | None:
    """Compute dual-ledger billing and persist the text-domain usage row.

    When ``calculator`` is ``None`` the dual ledger is bypassed entirely
    (used by chat / responses paths that do not yet enforce strict
    billing). The persisted row then carries only the raw token columns
    plus ``user_usage = {}`` (column default).

    ``waive_user_side=True`` records the user-side amount as 0 while the
    cost side and token projection stay as computed (failed calls, P-019).
    """

    enriched_usage = dict(usage)
    if input_tokens_include_cache is not None:
        enriched_usage.setdefault(
            USAGE_INPUT_INCLUDES_CACHE_KEY,
            bool(input_tokens_include_cache),
        )
    if enriched_usage.get(USAGE_INPUT_INCLUDES_CACHE_KEY):
        input_tokens = int(enriched_usage.get("input_tokens") or 0)
        cache_tokens = int(enriched_usage.get("cache_creation_input_tokens") or 0) + int(
            enriched_usage.get("cache_read_input_tokens") or 0
        )
        if cache_tokens > input_tokens:
            logger.warning(
                "inclusive input usage has cache tokens greater than input "
                "provider=%s model=%s input_tokens=%d cache_tokens=%d "
                "trace_id=%s request_id=%s",
                provider,
                model_id,
                input_tokens,
                cache_tokens,
                trace_id,
                request_id,
            )

    cost_amount = None
    cost_currency = None
    user_amount = None
    user_currency = None
    user_usage: Mapping[str, Any] | None = None
    billing: TextPricingComputation | None = None
    if calculator is not None:
        billing = await calculator.compute(
            pricing_uuid=model.pricing_uuid,
            model_id=model_id,
            provider=provider,
            provider_model=model.provider_model_name,
            usage=enriched_usage,
            tokens_multiplier=model.tokens_multiplier,
            tokens_price_adjustment_percent=model.tokens_price_adjustment_percent,
            cost_token_pricing=model.cost_token_pricing,
            at_utc=billing_at_utc,
            request_context=pricing_context,
        )
        # 首内容前断开且 input 为估算值(方案 A),或失败调用:用户侧记 0,成本侧照常。
        if waive_user_side or is_pre_first_content_disconnect(enriched_usage):
            billing = zero_user_side_billing(billing)
        # Cost side maps to the unadorned columns post migration 021.
        cost_amount = billing.cost_amount
        cost_currency = billing.cost_currency
        # User side maps to the new ``user_*`` columns and to the
        # ``/v1/messages`` response.
        user_amount = billing.amount
        user_currency = billing.currency
        user_usage = billing.user_usage

    typed_context = (
        pricing_context if isinstance(pricing_context, TextPricingRequestContext) else None
    )
    locked_at = (
        typed_context.policy.billing_at_utc
        if typed_context is not None
        else billing_at_utc or capture_billing_at_utc()
    )
    persisted_snapshot = build_text_billing_snapshot(
        billing=billing,
        request_context=typed_context,
        billing_at_utc=locked_at,
        requested_context_tier_id=None,
    ).to_dict()
    merged_extra_config = merge_usage_extra_config(
        extra_config,
        snapshot_key=TEXT_BILLING_SNAPSHOT_EXTRA_CONFIG_KEY,
        snapshot=persisted_snapshot,
    )

    await repository.create_record(
        trace_id=trace_id,
        request_id=request_id,
        provider=provider,
        model_id=model_id,
        model_uuid=model.uuid,
        raw_usage=enriched_usage,
        provider_model=model.provider_model_name,
        pricing_uuid=model.pricing_uuid,
        amount=cost_amount,
        currency=cost_currency,
        user_usage=user_usage,
        user_amount=user_amount,
        user_currency=user_currency,
        extra_config=merged_extra_config,
    )
    return billing


def failed_attempt_usage(exc: BaseException) -> Mapping[str, Any] | None:
    """Usage a failed provider attempt already paid for, or ``None``.

    Adapters attach it (``exc.usage``) only when the upstream reported a usage
    block before the gateway rejected the answer; timeouts and dropped
    connections carry none, and nothing is estimated for them.
    """

    usage = getattr(exc, "usage", None)
    if not isinstance(usage, Mapping):
        return None
    for key in _FAILED_USAGE_TOKEN_KEYS:
        try:
            if int(usage.get(key) or 0) > 0:
                return usage
        except (TypeError, ValueError):
            continue
    return None


async def record_failed_attempt_usage(
    *,
    exc: BaseException,
    repository: UsageBillingRecordRepository,
    calculator: TextPricingCalculator | None,
    trace_id: str,
    request_id: str,
    provider: str,
    model_id: str,
    model: RegisteredModel,
    input_tokens_include_cache: bool | None = None,
    billing_at_utc: datetime | None = None,
    pricing_context: TextPricingRequestContext | None = None,
) -> None:
    """Record the usage of a failed provider attempt (P-019 / A1).

    No-op when the exception carries no usage. The row is marked
    ``extra_config.outcome = "failed"`` with the error code; the cost side is
    computed as usual, the user side is recorded as 0 (callers are not billed
    for failed calls). Any error while recording
    is logged and swallowed so the original provider error still reaches the
    caller.
    """

    usage = failed_attempt_usage(exc)
    if usage is None:
        return
    error_code = getattr(exc, "code", None)
    try:
        await record_text_usage(
            repository=repository,
            calculator=calculator,
            trace_id=trace_id,
            request_id=request_id,
            provider=provider,
            model_id=model_id,
            model=model,
            usage=usage,
            input_tokens_include_cache=input_tokens_include_cache,
            billing_at_utc=billing_at_utc,
            pricing_context=pricing_context,
            extra_config={
                USAGE_EXTRA_KEY_OUTCOME: USAGE_OUTCOME_FAILED,
                USAGE_EXTRA_KEY_ERROR_CODE: str(error_code) if error_code is not None else None,
            },
            waive_user_side=True,
        )
    except Exception:
        logger.exception(
            "failed-attempt usage record failed provider=%s model=%s error_code=%s "
            "trace_id=%s request_id=%s",
            provider,
            model_id,
            error_code,
            trace_id,
            request_id,
        )


def build_pricing_response(billing: TextPricingComputation | None) -> dict | None:
    """Project dual-ledger billing into the public pricing response shape.

    Exposes **user-side only**: ``amount`` / ``currency`` are the
    sell-side price; ``user_usage`` is the five-axis multiplied token
    projection.  Cost-side numbers are intentionally stripped.
    """
    if billing is None:
        return None
    strategy_snapshot = billing.snapshot.get(PRICING_RESPONSE_KEY_BILLING_STRATEGY, {})
    return {
        PRICING_RESPONSE_KEY_PRICING_UUID: billing.pricing_uuid,
        PRICING_RESPONSE_KEY_CURRENCY: billing.currency,
        PRICING_RESPONSE_KEY_AMOUNT: str(billing.amount),
        PRICING_RESPONSE_KEY_USER_USAGE: dict(billing.user_usage),
        PRICING_RESPONSE_KEY_BREAKDOWN: billing.breakdown,
        PRICING_RESPONSE_KEY_BILLING_STRATEGY: {
            BILLING_STRATEGY_KEY_TOKENS_MULTIPLIER: strategy_snapshot.get(
                BILLING_STRATEGY_KEY_TOKENS_MULTIPLIER
            ),
            BILLING_STRATEGY_KEY_TOKENS_PRICE_ADJUSTMENT_PERCENT: strategy_snapshot.get(
                BILLING_STRATEGY_KEY_TOKENS_PRICE_ADJUSTMENT_PERCENT
            ),
            BILLING_STRATEGY_KEY_STRATEGY_SCALAR: strategy_snapshot.get(
                BILLING_STRATEGY_KEY_STRATEGY_SCALAR
            ),
        },
    }
