"""Resolve the user-side pricing rule to lock at async image submission.

Async image jobs are priced at completion time, which can be minutes
after the caller was accepted. To keep "the price shown / agreed at
submit" stable across an operator re-binding the catalog row or rolling
a new pricing version in between, the submit path records which
``pricing.id`` was active for the model at that instant
(``image_generation_job.locked_pricing_id`` + ``pricing_locked_at_ms``).
The worker then prices the job with that rule
(:meth:`ImagePricingCalculator.compute` ``pricing_lock=``).

Resolution mirrors the live lookup the calculator performs for sync
calls: ``model_catalog`` binding by ``(domain='image', provider,
provider_model_name)`` -> ``pricing`` row -> active at ``now``. When no
active rule is bound the lock is still taken with ``pricing_id=None``
so the completion path deterministically records "not billed" instead
of picking up a rule that only became active later.
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone

from stabledge_mh.domain.models.image_pricing_lock import ImagePricingLock
from stabledge_mh.repo.model_catalog_repository import ModelCatalogRepository
from stabledge_mh.repo.pricing_repository import PricingRepository
from stabledge_mh.services.pricing_rule_window import is_pricing_rule_active_at

_LOGGER = logging.getLogger("model_hub.image_pricing_lock_resolver")

_IMAGE_DOMAIN: str = "image"


class ImagePricingLockResolver:
    """Resolve an :class:`ImagePricingLock` for one async submission."""

    def __init__(
        self,
        *,
        model_catalog_repository: ModelCatalogRepository,
        pricing_repository: PricingRepository,
    ) -> None:
        self._model_catalog_repository = model_catalog_repository
        self._pricing_repository = pricing_repository

    async def resolve(
        self,
        *,
        provider: str,
        provider_model_name: str,
        locked_at: datetime,
        trace_id: str | None = None,
        request_id: str | None = None,
    ) -> ImagePricingLock:
        """Return the lock for ``(provider, provider_model_name)`` at ``locked_at``.

        ``pricing_id`` is ``None`` when the model has no catalog binding
        or the bound rule is not active at ``locked_at``.
        """
        at_utc = _as_utc(locked_at)
        catalog = await self._model_catalog_repository.find_by_provider_scope(
            domain=_IMAGE_DOMAIN,
            provider=provider,
            provider_model_name=provider_model_name,
        )
        if catalog is None or catalog.pricing_id is None:
            _LOGGER.warning(
                "no catalog pricing binding at image job submit; locking pricing_id=None "
                "provider=%s provider_model=%s trace_id=%s request_id=%s",
                provider,
                provider_model_name,
                trace_id,
                request_id,
            )
            return ImagePricingLock(pricing_id=None, locked_at=at_utc)
        rule = await self._pricing_repository.get_by_id(catalog.pricing_id)
        if rule is None or not is_pricing_rule_active_at(rule, at_utc):
            _LOGGER.warning(
                "bound pricing rule not active at image job submit; locking pricing_id=None "
                "provider=%s provider_model=%s bound_pricing_id=%s trace_id=%s request_id=%s",
                provider,
                provider_model_name,
                catalog.pricing_id,
                trace_id,
                request_id,
            )
            return ImagePricingLock(pricing_id=None, locked_at=at_utc)
        return ImagePricingLock(pricing_id=rule.id, locked_at=at_utc)


def lock_from_job_columns(
    *, locked_pricing_id: int | None, pricing_locked_at_ms: int | None
) -> ImagePricingLock | None:
    """Rebuild the lock persisted on ``image_generation_job``.

    ``pricing_locked_at_ms IS NULL`` marks a job submitted before
    migration 0011 / with locking disabled: those return ``None`` and
    keep the legacy live resolution at completion.
    """
    if pricing_locked_at_ms is None:
        return None
    return ImagePricingLock(
        pricing_id=locked_pricing_id,
        locked_at=datetime.fromtimestamp(pricing_locked_at_ms / 1000, tz=timezone.utc),
    )


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


__all__ = ["ImagePricingLockResolver", "lock_from_job_columns"]
