"""Pricing lock captured when an async image job is submitted."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime


@dataclass(frozen=True, slots=True)
class ImagePricingLock:
    """User-side pricing rule locked at async job submission.

    Persisted on ``image_generation_job`` as ``locked_pricing_id`` +
    ``pricing_locked_at_ms``. At completion the calculator loads the
    locked rule by id and evaluates its effective window at
    ``locked_at`` instead of re-resolving the (possibly re-bound)
    catalog binding at completion time.

    :ivar pricing_id: ``pricing.id`` bound and active at submission;
        ``None`` means "no active rule at lock time" and the job is
        not billed on the user side (``amount=None``).
    :ivar locked_at: timezone-aware UTC instant the lock was taken.
    """

    pricing_id: int | None
    locked_at: datetime
