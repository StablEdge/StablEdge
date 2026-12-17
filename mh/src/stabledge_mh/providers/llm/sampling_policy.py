"""Resolve sampling-parameter filtering from a model's :class:`SamplingPolicy`.

Shared provider-layer helper (sibling of :mod:`thinking_gating` and
:mod:`effort_downgrade`) so the Anthropic-family builders
(``anthropic`` / ``general_messages`` / relay messages) apply one
identical rule instead of each re-deriving "strip temperature when
thinking is on". Pure functions only; no I/O, no globals beyond the
literal window constants.

See the Anthropic
extended-thinking docs: while thinking is active, ``temperature`` and
``top_k`` modifications are rejected and ``top_p`` must sit inside the
``[0.95, 1.0]`` window.
"""

from __future__ import annotations

from dataclasses import dataclass

from stabledge_mh.domain.enums.sampling_policy_enum import SamplingPolicy

# Anthropic extended/adaptive thinking only accepts ``top_p`` inside this
# closed window; values outside are dropped so the upstream applies its
# default rather than returning 400.
THINKING_TOP_P_MIN: float = 0.95
THINKING_TOP_P_MAX: float = 1.0


@dataclass(frozen=True, slots=True)
class SamplingRule:
    """Per-call decision on which sampling parameters survive to the wire.

    :ivar drop_temperature: strip ``temperature`` entirely.
    :ivar drop_top_p: strip ``top_p`` entirely.
    :ivar drop_top_k: strip ``top_k`` entirely.
    :ivar clamp_top_p: when set, ``top_p`` values outside the inclusive
        ``(min, max)`` window are dropped (the vendor default applies).
        ``None`` means no window restriction.
    """

    drop_temperature: bool = False
    drop_top_p: bool = False
    drop_top_k: bool = False
    clamp_top_p: tuple[float, float] | None = None

    def filter_temperature(self, value: float | None) -> float | None:
        """Return ``value`` or ``None`` when the rule strips temperature."""
        return None if self.drop_temperature else value

    def filter_top_p(self, value: float | None) -> float | None:
        """Return ``value``, ``None`` when stripped, or ``None`` when out of window."""
        if self.drop_top_p:
            return None
        if value is not None and self.clamp_top_p is not None:
            low, high = self.clamp_top_p
            if value < low or value > high:
                return None
        return value

    def filter_top_k(self, value: int | None) -> int | None:
        """Return ``value`` or ``None`` when the rule strips top_k."""
        return None if self.drop_top_k else value


def resolve_sampling(policy: SamplingPolicy, *, thinking_active: bool) -> SamplingRule:
    """Project a :class:`SamplingPolicy` (plus thinking state) onto a :class:`SamplingRule`.

    :param policy: the model's declared sampling policy.
    :param thinking_active: whether the resolved thinking state for this
        call is ``enabled`` or ``adaptive`` (i.e. thinking will run).
    """
    if policy is SamplingPolicy.REJECTED:
        return SamplingRule(drop_temperature=True, drop_top_p=True, drop_top_k=True)
    if policy is SamplingPolicy.THINKING_LOCKED and thinking_active:
        return SamplingRule(
            drop_temperature=True,
            drop_top_k=True,
            clamp_top_p=(THINKING_TOP_P_MIN, THINKING_TOP_P_MAX),
        )
    return SamplingRule()


def enforce_temperature_top_p_exclusivity(
    temperature: float | None,
    top_p: float | None,
) -> tuple[float | None, float | None]:
    """Drop ``top_p`` when both sampling controls are present.

    Anthropic rejects a request that carries both ``temperature`` and
    ``top_p``. ``temperature`` is the more common control, so it wins and
    ``top_p`` is dropped. Either-or-neither inputs pass through unchanged.
    """
    if temperature is not None and top_p is not None:
        return temperature, None
    return temperature, top_p


__all__ = [
    "THINKING_TOP_P_MAX",
    "THINKING_TOP_P_MIN",
    "SamplingRule",
    "enforce_temperature_top_p_exclusivity",
    "resolve_sampling",
]
