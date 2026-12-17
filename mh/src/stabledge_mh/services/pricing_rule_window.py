"""Authoritative "is this pricing rule active right now?" judgement.

Both the per-call billing calculator (``ImagePricingCalculator``) and
the read-only capability projection layer (``/v1/image/capability*``
and the ``/v1/image/models`` pricing summary) must agree on which
:class:`PricingRecord` rows are eligible to surface. Putting the
predicate behind one named function prevents the two consumers from
drifting silently:

* The calculator uses it as a **defence-in-depth** check before
  charging at a rate; an inactive / out-of-window rule causes the
  user-side snapshot to fall back to "no rule matched" rather than
  silently using a stale price (see
  :class:`ImagePricingCalculator._compute_user`).
* The capability / models surfaces use it as a **public visibility**
  filter; an inactive / pre-effective / expired rule means the
  pricing summary collapses to ``null`` so agents and UI never see
  a rate the runtime would not actually charge at.

Active iff ``status='active'`` AND ``effective_from <= at_utc <
effective_to`` (with ``None`` ends meaning open-ended). The window
semantics mirror :meth:`PricingRepository.list_effective_options`,
which is the authoritative time-window query used by the management
UI; keeping that contract centralised here lets us evolve the rule
in one place if (for example) ``grace_period`` is ever added.
"""

from __future__ import annotations

from datetime import datetime, timezone

from stabledge_mh.domain.enums.pricing_status_enum import PricingStatusEnum
from stabledge_mh.repo.pricing_repository import PricingRecord


def is_pricing_rule_active_at(rule: PricingRecord, at_utc: datetime) -> bool:
    """Return whether ``rule`` is eligible to bill / surface at ``at_utc``.

    :param rule: pricing row read from SQL.
    :param at_utc: timezone-aware UTC instant the caller wants the
        decision relative to. Pass :func:`datetime.now(timezone.utc)`
        for the standard "now" semantics; tests pin a fixed clock to
        exercise the pre-effective / expired branches.
    :return: ``True`` when the rule should be honoured at ``at_utc``.
    """
    if rule.status != PricingStatusEnum.ACTIVE.value:
        return False
    return is_pricing_rule_window_open_at(rule, at_utc)


def is_pricing_rule_window_open_at(rule: PricingRecord, at_utc: datetime) -> bool:
    """Return whether ``at_utc`` falls inside the rule's effective window.

    Status is deliberately ignored: the async image pricing lock
    (``image_generation_job.locked_pricing_id``) already verified
    ``status='active'`` at submit time, and a later deactivation must
    not retroactively unbill a job accepted under that rule.
    """
    if rule.effective_from is not None and rule.effective_from > at_utc:
        return False
    if rule.effective_to is not None and rule.effective_to <= at_utc:
        return False
    return True


def is_pricing_rule_active_now(rule: PricingRecord) -> bool:
    """``is_pricing_rule_active_at(rule, datetime.now(timezone.utc))``.

    Convenience helper for call sites that always want the current
    wall-clock instant — the capability projection and the calculator
    both use this entry point.
    """
    return is_pricing_rule_active_at(rule, datetime.now(timezone.utc))


__all__ = [
    "is_pricing_rule_active_at",
    "is_pricing_rule_active_now",
    "is_pricing_rule_window_open_at",
]
