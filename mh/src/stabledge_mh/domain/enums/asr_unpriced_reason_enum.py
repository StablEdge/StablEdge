"""Why a completed ASR task carries no list price (migration 117)."""

from __future__ import annotations

from enum import Enum


class AsrUnpricedReasonEnum(str, Enum):
    """Stored in ``asr_task.pricing_snapshot.unpriced_reason`` and the
    ``multimedia_usage.user_pricing_snapshot`` of the task's usage row.

    The task still completes and its usage (audio seconds) is still recorded;
    only ``list_amount`` stays ``None``.
    """

    PRICING_DISABLED = "pricing_disabled"
    """No pricing component is wired into the service (tests / dev)."""
    DURATION_NOT_AVAILABLE = "duration_not_available"
    """The audio length could not be read, so per-second pricing has no quantity."""
    NO_CATALOG_BINDING = "no_catalog_binding"
    """No active ``model_catalog`` row (domain ``audio``) with a ``pricing_id``."""
    PRICING_RULE_NOT_FOUND = "pricing_rule_not_found"
    """The catalog points at a ``pricing.id`` that does not exist."""
    PRICING_RULE_INACTIVE = "pricing_rule_inactive"
    """The bound rule is not ``active`` or outside its effective window."""
    UNSUPPORTED_PRICING_MODE = "unsupported_pricing_mode"
    """The rule's mode is neither ``per_second`` nor ``per_request``."""
    PRICE_NOT_SET = "price_not_set"
    """The rule's price column for its mode is empty."""
    PRICING_LOOKUP_FAILED = "pricing_lookup_failed"
    """Reading the binding or the rule raised (logged); the task is not failed."""


__all__ = ["AsrUnpricedReasonEnum"]
