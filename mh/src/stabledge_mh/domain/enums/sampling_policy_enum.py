"""Sampling-parameter policy — how a model treats ``temperature`` / ``top_p`` / ``top_k``.

A single coarse ``supports_temperature_override`` boolean cannot express
the real-world matrix: Claude Sonnet/Opus 4.6 accept sampling parameters
only while thinking is *off* (rejecting / clamping them once adaptive or
manual thinking is active), whereas Opus 4.7+ and the OpenAI GPT-5.x
reasoning surface reject any non-default sampling value unconditionally.

The three tiers below capture that matrix declaratively so the provider
runtime never has to branch on the model version string:

* ``unrestricted``    — ``temperature`` / ``top_p`` forwarded as-is (the
  vendor still enforces "temperature OR top_p, not both"). Legacy models
  and Claude 4.6 with thinking disabled.
* ``thinking_locked`` — sampling is locked **only while thinking is
  active**: ``temperature`` / ``top_k`` are stripped and ``top_p`` is
  restricted to the thinking-compatible window; with thinking off the
  parameters flow through. Claude Sonnet/Opus 4.6.
* ``rejected``        — ``temperature`` / ``top_p`` / ``top_k`` are
  stripped in every case. Claude Opus 4.7 / 4.8 and the GPT-5.x
  reasoning surface.

The enum is the single source of truth shared by the persistence layer,
the relay context, and the provider builders. ``str``-based mixin keeps
wire-compat with the JSONB / column string value.
"""

from __future__ import annotations

from enum import Enum


class SamplingPolicy(str, Enum):
    """Per-model sampling-parameter handling policy."""

    UNRESTRICTED = "unrestricted"
    THINKING_LOCKED = "thinking_locked"
    REJECTED = "rejected"


SAMPLING_POLICY_VALUES: frozenset[str] = frozenset(p.value for p in SamplingPolicy)
"""All legal wire values for ``model_config.sampling_policy``."""

SAMPLING_POLICY_DEFAULT: SamplingPolicy = SamplingPolicy.UNRESTRICTED
"""Fallback when a row carries no (or an unrecognised) policy value."""


def parse_sampling_policy(value: object) -> SamplingPolicy:
    """Coerce a stored / wire value into :class:`SamplingPolicy`.

    Caller-sovereignty: an unknown or empty value falls back to
    :data:`SAMPLING_POLICY_DEFAULT` (``unrestricted``) rather than
    raising, so a malformed DB row never aborts a live call. Strict
    validation of the literal happens in the admin write path.
    """
    if isinstance(value, SamplingPolicy):
        return value
    if value is None:
        return SAMPLING_POLICY_DEFAULT
    text = str(value).strip().lower()
    if text not in SAMPLING_POLICY_VALUES:
        return SAMPLING_POLICY_DEFAULT
    return SamplingPolicy(text)


__all__ = [
    "SAMPLING_POLICY_DEFAULT",
    "SAMPLING_POLICY_VALUES",
    "SamplingPolicy",
    "parse_sampling_policy",
]
