"""LLM ``model_config.thinking_efforts`` JSON schema constants.

Single source of truth for every literal key and value that appears in
the ``thinking_efforts`` JSONB column and its parsed runtime form. The
column stores a list of option objects::

    [
      {
        "id": "high",
        "display_name": "高",
        "wire": {
          "type": "string",
          "field": "effort",
          "value": "high"
        }
      },
      {
        "id": "none",
        "display_name": "默认",
        "wire": null
      }
    ]

Every layer (parser, repository validator, request schema, provider
wire applier) MUST import its constants from this module rather than
re-spelling the literal. Adding a new wire ``field`` requires updating
:data:`THINKING_EFFORTS_WIRE_FIELD_ALLOWED` so the validator accepts it
*and* the provider builder that consumes the field — never one without
the other.

The module is intentionally dependency-light (stdlib only) so it can
be imported from every layer without creating cycles.
"""

from __future__ import annotations

# Top-level option keys
THINKING_EFFORTS_ID = "id"
THINKING_EFFORTS_DISPLAY_NAME = "display_name"
THINKING_EFFORTS_WIRE = "wire"
# Marks the option the runtime applies when the caller omits / sends an
# unknown ``reasoning_effort`` id. Exactly one option per menu may carry
# ``is_default: true`` (enforced on write). Replaces the per-row
# ``model_config.thinking_effort`` pin retired by migration 032.
THINKING_EFFORTS_IS_DEFAULT = "is_default"

# ``wire`` object keys
THINKING_EFFORTS_WIRE_TYPE = "type"
THINKING_EFFORTS_WIRE_FIELD = "field"
THINKING_EFFORTS_WIRE_VALUE = "value"

# Allowed values for ``wire.type``
THINKING_EFFORTS_WIRE_TYPE_STRING = "string"
THINKING_EFFORTS_WIRE_TYPE_INT = "int"

THINKING_EFFORTS_WIRE_TYPE_ALLOWED: frozenset[str] = frozenset(
    {THINKING_EFFORTS_WIRE_TYPE_STRING, THINKING_EFFORTS_WIRE_TYPE_INT}
)

# Allowed values for ``wire.field``. These are the runtime parameters the
# provider builders know how to apply on the wire-bound payload:
#   * ``effort``           — Anthropic ``output_config.effort`` /
#                            OpenAI Responses ``reasoning.effort``.
#   * ``reasoning_effort`` — DeepSeek ``reasoning_effort`` /
#                            OpenAI Chat Completions ``reasoning_effort``.
#   * ``thinking_budget``  — Qwen ``thinking_budget`` (integer token count).
#   * ``reasoning.effort`` — Chat Completions nested ``reasoning.effort``
#                            (compatible relays); builders without a nested
#                            surface treat it like ``reasoning_effort``.
#   * ``thinking_effort``  — Chat Completions top-level ``thinking_effort``
#                            (compatible servers); only the generic
#                            Chat Completions builder writes it, others treat
#                            it like ``reasoning_effort``.
#
# Adding a new field here requires teaching at least one provider
# builder to honour it; otherwise the wire becomes a no-op at runtime.
THINKING_EFFORTS_WIRE_FIELD_EFFORT = "effort"
THINKING_EFFORTS_WIRE_FIELD_REASONING_EFFORT = "reasoning_effort"
THINKING_EFFORTS_WIRE_FIELD_THINKING_BUDGET = "thinking_budget"
THINKING_EFFORTS_WIRE_FIELD_NESTED_REASONING_EFFORT = "reasoning.effort"
THINKING_EFFORTS_WIRE_FIELD_THINKING_EFFORT = "thinking_effort"

THINKING_EFFORTS_WIRE_FIELD_ALLOWED: frozenset[str] = frozenset(
    {
        THINKING_EFFORTS_WIRE_FIELD_EFFORT,
        THINKING_EFFORTS_WIRE_FIELD_REASONING_EFFORT,
        THINKING_EFFORTS_WIRE_FIELD_THINKING_BUDGET,
        THINKING_EFFORTS_WIRE_FIELD_NESTED_REASONING_EFFORT,
        THINKING_EFFORTS_WIRE_FIELD_THINKING_EFFORT,
    }
)

# Mapping from ``wire.field`` → expected ``wire.type``. Mismatches are
# rejected by the validator so an admin cannot store
# ``thinking_budget: "81920"`` (string) by accident.
THINKING_EFFORTS_WIRE_FIELD_TO_TYPE: dict[str, str] = {
    THINKING_EFFORTS_WIRE_FIELD_EFFORT: THINKING_EFFORTS_WIRE_TYPE_STRING,
    THINKING_EFFORTS_WIRE_FIELD_REASONING_EFFORT: THINKING_EFFORTS_WIRE_TYPE_STRING,
    THINKING_EFFORTS_WIRE_FIELD_THINKING_BUDGET: THINKING_EFFORTS_WIRE_TYPE_INT,
    THINKING_EFFORTS_WIRE_FIELD_NESTED_REASONING_EFFORT: THINKING_EFFORTS_WIRE_TYPE_STRING,
    THINKING_EFFORTS_WIRE_FIELD_THINKING_EFFORT: THINKING_EFFORTS_WIRE_TYPE_STRING,
}

# Audit tags emitted by ``apply_thinking_effort``. Suffix is the option
# ``id`` so observability dashboards can group requests by effort tier.
#   * APPLIED   — the caller's ``reasoning_effort`` id matched a menu
#                 option and that option's wire was injected.
#   * DEFAULTED — the caller omitted ``reasoning_effort`` (or sent an
#                 unknown id) so the menu's ``is_default`` option was used.
# Migration 032 moved effort selection back to request time, so the
# runtime once again resolves an id against the menu and records which
# of the two paths produced the applied option.
AUDIT_THINKING_EFFORT_APPLIED = "thinking_effort_applied"
AUDIT_THINKING_EFFORT_DEFAULTED = "thinking_effort_defaulted"

# Anthropic ``thinking.display`` wire key and values (migration 035).
# Opus 4.7+ defaults to ``omitted`` when absent; gateways inject
# ``summarized`` for thinking-capable Anthropic-family models unless
# the operator overrides via ``model_config.thinking_display``.
THINKING_KEY_DISPLAY = "display"
THINKING_DISPLAY_SUMMARIZED = "summarized"
THINKING_DISPLAY_OMITTED = "omitted"

THINKING_DISPLAY_ALLOWED: frozenset[str] = frozenset(
    {THINKING_DISPLAY_SUMMARIZED, THINKING_DISPLAY_OMITTED}
)


__all__ = [
    "AUDIT_THINKING_EFFORT_APPLIED",
    "AUDIT_THINKING_EFFORT_DEFAULTED",
    "THINKING_EFFORTS_DISPLAY_NAME",
    "THINKING_EFFORTS_ID",
    "THINKING_EFFORTS_IS_DEFAULT",
    "THINKING_EFFORTS_WIRE",
    "THINKING_EFFORTS_WIRE_FIELD",
    "THINKING_EFFORTS_WIRE_FIELD_ALLOWED",
    "THINKING_EFFORTS_WIRE_FIELD_EFFORT",
    "THINKING_EFFORTS_WIRE_FIELD_NESTED_REASONING_EFFORT",
    "THINKING_EFFORTS_WIRE_FIELD_REASONING_EFFORT",
    "THINKING_EFFORTS_WIRE_FIELD_THINKING_BUDGET",
    "THINKING_EFFORTS_WIRE_FIELD_THINKING_EFFORT",
    "THINKING_EFFORTS_WIRE_FIELD_TO_TYPE",
    "THINKING_EFFORTS_WIRE_TYPE",
    "THINKING_EFFORTS_WIRE_TYPE_ALLOWED",
    "THINKING_EFFORTS_WIRE_TYPE_INT",
    "THINKING_EFFORTS_WIRE_TYPE_STRING",
    "THINKING_EFFORTS_WIRE_VALUE",
    "THINKING_DISPLAY_ALLOWED",
    "THINKING_DISPLAY_OMITTED",
    "THINKING_DISPLAY_SUMMARIZED",
    "THINKING_KEY_DISPLAY",
]
