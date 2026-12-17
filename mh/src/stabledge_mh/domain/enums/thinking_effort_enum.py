"""Thinking effort tier — 5-level Anthropic-aligned best-effort hint.

The unified ``LlmRequest.reasoning_effort`` is a *best-effort hint* that
maps to the most expressive vendor effort surface (Claude adaptive
thinking 5-tier). Per-provider builders silently downgrade or ignore
tiers the upstream model cannot honour:

* anthropic / claude-sonnet-4-6 — accepts ``low | medium | high | max``
  natively; ``xhigh`` is downgraded to ``high`` (sonnet-class model).
  The opus class accepts the full 5 tiers.
* openai / gpt-5.5 — accepts ``low | medium | high | xhigh`` plus the
  vendor ``effort=none`` slot used by the disabled path; ``max`` is
  downgraded to ``high``.
* deepseek — vendor surface accepts the literal effort string; the
  vendor internally collapses ``low`` / ``medium`` to ``high`` and
  ``xhigh`` to ``max``.
* qwen — vendor surface accepts ``thinking_budget: int``; the runtime
  maps each tier to a token budget via
  :data:`app.providers.llm.qwen.constants.QWEN_EFFORT_TO_THINKING_BUDGET`.
* moonshot / zai — vendors do not expose effort tiers; the per-provider
  builder silently ignores ``LlmRequest.reasoning_effort``.

The enum is exposed through :class:`ThinkingEffort` so the API schemas
and runtime gating share a single source of truth without re-typing the
literal strings. ``str``-based mixin keeps wire-compat with the legacy
JSON contract (``{"reasoning_effort": "high"}``).
"""

from __future__ import annotations

from enum import Enum


class ThinkingEffort(str, Enum):
    """5-tier thinking effort hint (caller-side input).

    Ordering is from least to most thinking budget:
    ``LOW`` < ``MEDIUM`` < ``HIGH`` < ``MAX`` < ``XHIGH``.
    """

    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"
    MAX = "max"
    XHIGH = "xhigh"


THINKING_EFFORT_VALUES: frozenset[str] = frozenset(e.value for e in ThinkingEffort)
"""All legal wire values for the ``reasoning_effort`` field."""


# ``THINKING_EFFORT_DEFAULT`` was retired: the runtime no longer
# fabricates a fallback tier. Since migration 032 each model's
# ``thinking_efforts`` menu marks one option ``is_default``, and
# :func:`app.providers.llm.thinking_gating.apply_thinking_effort`
# resolves the caller's ``reasoning_effort`` id against that menu,
# falling back to the default when it is unset or unknown.


__all__ = [
    "THINKING_EFFORT_VALUES",
    "ThinkingEffort",
]
