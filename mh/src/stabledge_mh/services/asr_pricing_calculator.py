"""Price of one completed ASR task (migrations 117 / 124).

The rule is found the same way as for images (``ImagePricingCalculator``):
the active ``model_catalog`` row of ``(domain='audio', provider,
provider_model_name)`` points at a ``pricing`` row through ``pricing_id``,
which must be active at the time of pricing (``is_pricing_rule_active_at``).
There is no fallback to any other rule and no provider branch: which model is
priced at which price is decided by the catalog binding alone.

Supported modes (``pricing_validation`` allows exactly these for ``audio``):

* ``per_second``: priced by the hour.
  The hourly price is ``price_per_second x 3600`` rounded half-up to 2
  places and ``list_amount = seconds x hourly price / 3600`` rounded half-up
  to 8 places once, so one hour of a rule storing ``0.00010833`` is exactly
  ``0.39``. The seconds are rounded like ``asr_task.audio_seconds``
  (``NUMERIC(12, 3)``) so the stored row reproduces the price;
* ``per_request``: ``price_per_request`` once per task.

Charging (design B5 / B14): the rule's own ``extra_config.charge_enabled``
decides. Only JSON ``true`` charges ``list_amount``; anything else (missing,
``false``, ``"true"``, ``1``) keeps the task free: ``amount`` is ``0``,
``waived`` with ``ASR_PRICING_WAIVED_REASON`` (``asr_free_period``). Either
way model-hub only records the amount; nothing is deducted anywhere (B17).

A task that cannot be priced is not an error: its ``list_amount`` stays
``None`` with an :class:`AsrUnpricedReasonEnum` and it is charged ``0``.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Mapping
from datetime import datetime, timezone
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Protocol

from stabledge_mh.config.asr_constants import (
    ASR_AMOUNT_QUANTUM,
    ASR_AUDIO_SECONDS_QUANTUM,
    ASR_MODEL_DOMAIN,
    ASR_PRICE_PER_HOUR_QUANTUM,
    ASR_PRICING_CHARGE_ENABLED_KEY,
    ASR_PRICING_WAIVED_REASON,
    ASR_SECONDS_PER_HOUR,
)
from stabledge_mh.domain.enums.asr_unpriced_reason_enum import AsrUnpricedReasonEnum
from stabledge_mh.domain.enums.pricing_mode_enum import PricingModeEnum, parse_pricing_mode
from stabledge_mh.domain.models.asr_task import AsrTaskPricing
from stabledge_mh.repo.model_catalog_repository import ModelCatalogRepository
from stabledge_mh.repo.pricing_repository import PricingRecord, PricingRepository
from stabledge_mh.services.pricing_rule_window import is_pricing_rule_active_at

_ZERO = Decimal(0)
_AMOUNT_QUANTUM = Decimal(ASR_AMOUNT_QUANTUM)
_SECONDS_QUANTUM = Decimal(ASR_AUDIO_SECONDS_QUANTUM)
_PRICE_PER_HOUR_QUANTUM = Decimal(ASR_PRICE_PER_HOUR_QUANTUM)
_SECONDS_PER_HOUR = Decimal(ASR_SECONDS_PER_HOUR)


class AsrUsagePricer(Protocol):
    """Prices the usage of one completed task (the application service's view)."""

    async def price(
        self, *, provider: str, provider_model: str, audio_seconds: float | None
    ) -> AsrTaskPricing:
        """List price and charged amount; never raises for a missing rule.

        :param provider: ``ProviderEnum`` value of the task's model.
        :param provider_model: upstream model name of the task's model.
        :param audio_seconds: billable seconds; ``None`` when unreadable.
        """
        ...


def billable_seconds(audio_seconds: float) -> Decimal:
    """Seconds as stored in ``asr_task.audio_seconds`` (3 decimals)."""
    return Decimal(str(audio_seconds)).quantize(_SECONDS_QUANTUM, rounding=ROUND_HALF_UP)


def _usable_seconds(audio_seconds: float | None) -> Decimal | None:
    """Billable seconds, or ``None`` for a missing / NaN / infinite / negative length."""
    if audio_seconds is None or not math.isfinite(audio_seconds) or audio_seconds < 0:
        return None
    return billable_seconds(audio_seconds)


def price_per_hour(price_per_second: Decimal) -> Decimal:
    """``price_per_second x 3600`` rounded half-up to 2 places (design B13)."""
    return (price_per_second * _SECONDS_PER_HOUR).quantize(
        _PRICE_PER_HOUR_QUANTUM, rounding=ROUND_HALF_UP
    )


def charge_enabled(extra_config: Mapping[str, Any] | None) -> bool:
    """The rule's charge switch: only JSON ``true`` charges (design B5)."""
    if not isinstance(extra_config, Mapping):
        return False
    return extra_config.get(ASR_PRICING_CHARGE_ENABLED_KEY) is True


def unpriced_asr_pricing(
    reason: AsrUnpricedReasonEnum,
    *,
    rule: PricingRecord | None = None,
    pricing_id: int | None = None,
    catalog_uuid: str | None = None,
) -> AsrTaskPricing:
    """A waived charge without list price; ``rule`` / ids only for the audit trail."""
    return AsrTaskPricing(
        amount=_ZERO,
        waived=True,
        waived_reason=ASR_PRICING_WAIVED_REASON,
        pricing_mode=None if rule is None else rule.pricing_mode,
        pricing_id=pricing_id if rule is None else rule.id,
        pricing_uuid=None if rule is None else rule.uuid,
        plan_code=None if rule is None else rule.plan_code,
        catalog_uuid=catalog_uuid,
        unpriced_reason=reason,
    )


def _priced(
    rule: PricingRecord,
    *,
    unit_price: Decimal,
    list_amount: Decimal,
    catalog_uuid: str,
    hourly_price: Decimal | None = None,
) -> AsrTaskPricing:
    """Charged at ``list_amount`` with the switch on, else waived at ``0``."""
    rounded = list_amount.quantize(_AMOUNT_QUANTUM, rounding=ROUND_HALF_UP)
    charged = charge_enabled(rule.extra_config)
    return AsrTaskPricing(
        amount=rounded if charged else _ZERO,
        waived=not charged,
        waived_reason=None if charged else ASR_PRICING_WAIVED_REASON,
        list_amount=rounded,
        currency=rule.currency,
        pricing_mode=rule.pricing_mode,
        unit_price=unit_price,
        price_per_hour=hourly_price,
        pricing_id=rule.id,
        pricing_uuid=rule.uuid,
        plan_code=rule.plan_code,
        catalog_uuid=catalog_uuid,
    )


def price_with_rule(
    rule: PricingRecord, *, audio_seconds: float | None, catalog_uuid: str
) -> AsrTaskPricing:
    """Apply one active ``audio`` rule to a task's seconds."""
    mode = parse_pricing_mode(rule.pricing_mode)
    if mode is PricingModeEnum.PER_SECOND:
        if rule.price_per_second is None:
            return unpriced_asr_pricing(
                AsrUnpricedReasonEnum.PRICE_NOT_SET, rule=rule, catalog_uuid=catalog_uuid
            )
        seconds = _usable_seconds(audio_seconds)
        if seconds is None:
            return unpriced_asr_pricing(
                AsrUnpricedReasonEnum.DURATION_NOT_AVAILABLE, rule=rule, catalog_uuid=catalog_uuid
            )
        hourly = price_per_hour(rule.price_per_second)
        return _priced(
            rule,
            unit_price=rule.price_per_second,
            list_amount=seconds * hourly / _SECONDS_PER_HOUR,
            catalog_uuid=catalog_uuid,
            hourly_price=hourly,
        )
    if mode is PricingModeEnum.PER_REQUEST:
        if rule.price_per_request is None:
            return unpriced_asr_pricing(
                AsrUnpricedReasonEnum.PRICE_NOT_SET, rule=rule, catalog_uuid=catalog_uuid
            )
        return _priced(
            rule,
            unit_price=rule.price_per_request,
            list_amount=rule.price_per_request,
            catalog_uuid=catalog_uuid,
        )
    return unpriced_asr_pricing(
        AsrUnpricedReasonEnum.UNSUPPORTED_PRICING_MODE, rule=rule, catalog_uuid=catalog_uuid
    )


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


class SqlAsrPricingCalculator:
    """:class:`AsrUsagePricer` over ``model_catalog`` + ``pricing``."""

    def __init__(
        self,
        *,
        model_catalog_repository: ModelCatalogRepository,
        pricing_repository: PricingRepository,
        clock: Callable[[], datetime] = _utc_now,
    ) -> None:
        """
        :param clock: aware UTC "now" for the rule's effective window (tests pin it).
        """
        self._model_catalog_repository = model_catalog_repository
        self._pricing_repository = pricing_repository
        self._clock = clock

    async def price(
        self, *, provider: str, provider_model: str, audio_seconds: float | None
    ) -> AsrTaskPricing:
        catalog = await self._model_catalog_repository.find_by_provider_scope(
            domain=ASR_MODEL_DOMAIN, provider=provider, provider_model_name=provider_model
        )
        if catalog is None or catalog.pricing_id is None:
            return unpriced_asr_pricing(
                AsrUnpricedReasonEnum.NO_CATALOG_BINDING,
                catalog_uuid=None if catalog is None else catalog.uuid,
            )
        rule = await self._pricing_repository.get_by_id(catalog.pricing_id)
        if rule is None:
            return unpriced_asr_pricing(
                AsrUnpricedReasonEnum.PRICING_RULE_NOT_FOUND,
                pricing_id=catalog.pricing_id,
                catalog_uuid=catalog.uuid,
            )
        if not is_pricing_rule_active_at(rule, self._clock()):
            return unpriced_asr_pricing(
                AsrUnpricedReasonEnum.PRICING_RULE_INACTIVE, rule=rule, catalog_uuid=catalog.uuid
            )
        return price_with_rule(rule, audio_seconds=audio_seconds, catalog_uuid=catalog.uuid)


__all__ = [
    "AsrUsagePricer",
    "SqlAsrPricingCalculator",
    "billable_seconds",
    "charge_enabled",
    "price_per_hour",
    "price_with_rule",
    "unpriced_asr_pricing",
]
