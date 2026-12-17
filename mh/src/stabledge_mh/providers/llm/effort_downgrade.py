"""Per-provider effort tier downgrade helpers.

The unified ``LlmRequest.reasoning_effort`` accepts the 5-tier Anthropic
adaptive thinking spectrum (``low | medium | high | max | xhigh``).
Different vendor models accept different subsets — keeping a single
shared downgrade module here lets ``general_messages`` /
``general_responses`` / per-provider builders all compute the same
fallback without duplicating literal ladders.

The §2.5 matrix in ``provider_tokens_thinking_matrix.md`` is the source
of truth. Update both at the same time when a new tier ships upstream.

Engineering constraints:
* Pure functions only (no I/O, no globals besides the literal mapping).
* Caller is responsible for normalising the input string (lowercased,
  whitespace stripped). The helpers fall back to ``None`` on unknown
  input so the upstream wire field gets omitted rather than rejecting
  on a typo — caller-sovereignty applies all the way down.
* Returns the **string tier** the per-provider builder should send
  upstream (or ``None`` to omit the wire field altogether). It does
  *not* perform vendor-specific translation (e.g. qwen budget mapping).
"""

from __future__ import annotations

from stabledge_mh.domain.enums.thinking_effort_enum import THINKING_EFFORT_VALUES, ThinkingEffort

# Anthropic claude-sonnet-4-6 accepts ``low | medium | high | max``
# natively. ``xhigh`` is opus-only — sonnet downgrades to ``high``
# rather than rejecting so the caller's "give me everything you can"
# hint still results in maximum sonnet effort.
_SONNET_4_6_LADDER: dict[str, str] = {
    ThinkingEffort.LOW.value: ThinkingEffort.LOW.value,
    ThinkingEffort.MEDIUM.value: ThinkingEffort.MEDIUM.value,
    ThinkingEffort.HIGH.value: ThinkingEffort.HIGH.value,
    ThinkingEffort.MAX.value: ThinkingEffort.MAX.value,
    ThinkingEffort.XHIGH.value: ThinkingEffort.HIGH.value,
}

# OpenAI gpt-5.5 accepts ``none | low | medium | high | xhigh``.
# ``max`` was introduced with gpt-5.6 and is not accepted by gpt-5.5,
# so it downgrades to ``high`` rather than rejecting.
_GPT_5_5_LADDER: dict[str, str] = {
    "none": "none",
    ThinkingEffort.LOW.value: ThinkingEffort.LOW.value,
    ThinkingEffort.MEDIUM.value: ThinkingEffort.MEDIUM.value,
    ThinkingEffort.HIGH.value: ThinkingEffort.HIGH.value,
    ThinkingEffort.MAX.value: ThinkingEffort.HIGH.value,
    ThinkingEffort.XHIGH.value: ThinkingEffort.XHIGH.value,
}

# OpenAI gpt-5.6 accepts the full native ladder. ``none`` remains outside
# the historical cross-provider ThinkingEffort enum because Anthropic does
# not expose it as an effort tier, but it is a valid OpenAI wire value.
_GPT_5_6_LADDER: dict[str, str] = {
    "none": "none",
    ThinkingEffort.LOW.value: ThinkingEffort.LOW.value,
    ThinkingEffort.MEDIUM.value: ThinkingEffort.MEDIUM.value,
    ThinkingEffort.HIGH.value: ThinkingEffort.HIGH.value,
    ThinkingEffort.XHIGH.value: ThinkingEffort.XHIGH.value,
    ThinkingEffort.MAX.value: ThinkingEffort.MAX.value,
}


def _normalise(effort: str | None) -> str | None:
    """Lowercase + validate against the 5-tier enum, returning ``None`` for unknown.

    Caller-sovereignty: an unrecognised tier is silently dropped (returns
    ``None``) so the per-provider builder omits the upstream wire field
    rather than throwing. Validation of the literal value itself happens
    upstream in the API schema layer (Pydantic validator on the request
    DTO); this helper only guards against a builder that forgot to
    normalise.
    """

    if effort is None:
        return None
    text = str(effort).strip().lower()
    if not text or text not in THINKING_EFFORT_VALUES:
        return None
    return text


def downgrade_for_anthropic_sonnet_4_6(effort: str | None) -> str | None:
    """Map a 5-tier hint onto Anthropic claude-sonnet-4-6's accepted set.

    See §2.5 of ``provider_tokens_thinking_matrix.md``: ``xhigh`` is
    not supported on the sonnet class, so it downgrades to ``high``.
    All other tiers pass through unchanged.
    """

    canonical = _normalise(effort)
    if canonical is None:
        return None
    return _SONNET_4_6_LADDER[canonical]


def downgrade_for_openai_gpt_5_5(effort: str | None) -> str | None:
    """Map an effort hint onto OpenAI gpt-5.5's accepted set.

    GPT-5.5 predates OpenAI's ``max`` tier, so ``max`` downgrades to
    ``high``. Its native ``none`` and the other supported tiers pass
    through unchanged.
    """

    if effort is None:
        return None
    canonical = str(effort).strip().lower()
    if canonical not in _GPT_5_5_LADDER:
        return None
    return _GPT_5_5_LADDER[canonical]


def downgrade_for_openai_gpt_5_6(effort: str | None) -> str | None:
    """Validate an OpenAI gpt-5.6 effort while preserving native ``max``."""

    if effort is None:
        return None
    canonical = str(effort).strip().lower()
    if canonical not in _GPT_5_6_LADDER:
        return None
    return _GPT_5_6_LADDER[canonical]


__all__ = [
    "downgrade_for_anthropic_sonnet_4_6",
    "downgrade_for_openai_gpt_5_5",
    "downgrade_for_openai_gpt_5_6",
]
