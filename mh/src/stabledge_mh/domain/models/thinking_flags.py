"""The four flat thinking flags of a model and the rules that tie them together.

Alignment doc 0.4.7 section 2.1: the catalogue exposes ``has_thinking``,
``supports_thinking_disabled`` and ``default_thinking`` (``thinking_forced`` is
kept for older readers). The standalone service and the Lite core derive the
published values with :func:`published_thinking_flags`, and writes are
checked with :func:`thinking_flag_conflicts`, so both sides follow one rule.
"""

from __future__ import annotations

from dataclasses import dataclass, replace


@dataclass(frozen=True, slots=True)
class ThinkingFlags:
    has_thinking: bool
    supports_thinking_disabled: bool
    thinking_forced: bool
    default_thinking: bool


def thinking_flag_conflicts(flags: ThinkingFlags) -> tuple[str, ...]:
    """Contradictions a stored row must not hold (empty when consistent)."""
    conflicts: list[str] = []
    if flags.thinking_forced and flags.supports_thinking_disabled:
        conflicts.append("supports_thinking_disabled must be false while thinking_forced is true")
    if flags.thinking_forced and not flags.has_thinking:
        conflicts.append("thinking_forced must be false while has_thinking is false")
    return tuple(conflicts)


def published_thinking_flags(flags: ThinkingFlags, *, mh_can_turn_off: bool) -> ThinkingFlags:
    """Values the catalogue publishes, derived from the stored ones.

    * no thinking at all: nothing can be switched, nothing is on;
    * forced thinking: cannot be turned off and is on by default;
    * MH cannot send a real "off" to this site (``mh_can_turn_off`` false,
      from the capability data): ``supports_thinking_disabled`` is false;
    * otherwise the stored values as they are.
    """
    if not flags.has_thinking:
        return ThinkingFlags(
            has_thinking=False,
            supports_thinking_disabled=False,
            thinking_forced=False,
            default_thinking=False,
        )
    if flags.thinking_forced:
        return ThinkingFlags(
            has_thinking=True,
            supports_thinking_disabled=False,
            thinking_forced=True,
            default_thinking=True,
        )
    if flags.supports_thinking_disabled and not mh_can_turn_off:
        return replace(flags, supports_thinking_disabled=False)
    return flags


__all__ = ["ThinkingFlags", "published_thinking_flags", "thinking_flag_conflicts"]
