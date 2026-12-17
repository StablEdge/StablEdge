"""Shared model-level thinking capability gating for provider runtimes.

Background
----------
``LlmRequest.thinking`` is a four-state input on the unified Anthropic-style
contract::

    thinking == None                       # 走上游默认 (vendor_default)
    thinking == {"type": "enabled",  ...}  # 显式请求开启 thinking
    thinking == {"type": "adaptive", ...}  # 让上游自适应思考力度（v2 新增）
    thinking == {"type": "disabled", ...}  # 显式请求关闭 thinking

Before this rollout the provider runtime called ``extra_fields.normalize_thinking``
directly on the request payload, with no model-level capability check. That
let "pseudo-disabled" requests slip through for reasoning-only models
(DeepSeek thinking, Moonshot K2.6, GPT-5 reasoning) where the upstream
silently kept thinking on regardless of the disabled flag.

Phase 3 of the provider-contract-alignment plan promotes the gating decision
into a shared helper so every provider builder gates against the same set
of model capabilities (sourced from ``model_config``):

* ``supports_thinking``           — model exposes a thinking surface at all.
* ``supports_thinking_disabled``  — model accepts ``{"type":"disabled"}``.
* ``thinking_forced``             — reasoning-only model; an explicit
                                     disabled request is coerced to
                                     enabled (same when
                                     ``supports_thinking_disabled`` is
                                     false).
* ``default_thinking``            — vendor's default behaviour when
                                     ``thinking`` is omitted (audit only;
                                     not consulted by the gate).

The adaptive state added in v2 of the matrix differs from ``enabled`` in
that it asks the *vendor* to decide effort. Anthropic exposes an explicit
adaptive wire field; other providers are translated to ``enabled`` because
they do not expose adaptive natively. Adaptive is also non-rejecting:
when the model has no thinking surface at all, the gate downgrades to
``vendor_default`` instead of raising — this matches the caller-side
"hint, not assertion" semantics of adaptive.

``disabled`` on a model with no thinking surface is a no-op the same way
(``vendor_default``, nothing sent): the caller asked for no thinking and
the model has none. Clients with a global "deep thinking off" switch send
it to every model, including models added without capability data.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from stabledge_mh.config.llm_thinking_constants import (
    AUDIT_THINKING_EFFORT_APPLIED,
    AUDIT_THINKING_EFFORT_DEFAULTED,
    THINKING_DISPLAY_SUMMARIZED,
    THINKING_EFFORTS_WIRE_FIELD_EFFORT,
    THINKING_EFFORTS_WIRE_FIELD_NESTED_REASONING_EFFORT,
    THINKING_EFFORTS_WIRE_FIELD_REASONING_EFFORT,
    THINKING_EFFORTS_WIRE_FIELD_THINKING_BUDGET,
    THINKING_EFFORTS_WIRE_FIELD_THINKING_EFFORT,
    THINKING_KEY_DISPLAY,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException
from stabledge_mh.domain.models.thinking_efforts import (
    ThinkingEffortOption,
    default_thinking_effort,
)
from stabledge_mh.services.capability_data import THINKING_OFF_BETWEEN_TOOLS, thinking_off_for_model

THINKING_KEY_TYPE = "type"
THINKING_TYPE_ENABLED = "enabled"
THINKING_TYPE_DISABLED = "disabled"
THINKING_TYPE_ADAPTIVE = "adaptive"
# Claude Sonnet 5.5 rejects ``disabled``; ``between_tools`` is its only
# "do not think before responding" wire value.
THINKING_TYPE_BETWEEN_TOOLS = "between_tools"

# Resolution literals returned in :class:`ThinkingDecision`. Keep these
# in sync with the audit tag suffixes below — both are part of the
# matrix §2.3 contract and the public ``thinking_alignment.md`` doc.
RESOLUTION_VENDOR_DEFAULT = "vendor_default"
RESOLUTION_ENABLED = "enabled"
RESOLUTION_ADAPTIVE = "adaptive"
RESOLUTION_DISABLED = "disabled"

# Audit tag the gating layer attaches to ``LlmRequest._ignored_fields``
# (or whatever audit channel each provider uses). Tag values are part of
# the matrix §2.3 contract and must stay aligned across providers.
AUDIT_THINKING_VENDOR_DEFAULT = "thinking_resolution=vendor_default"
AUDIT_THINKING_DISABLED = "thinking_resolution=disabled"
AUDIT_THINKING_ENABLED = "thinking_resolution=enabled"
AUDIT_THINKING_ADAPTIVE = "thinking_resolution=adaptive"
AUDIT_THINKING_ADAPTIVE_FALLBACK = "thinking_resolution=adaptive_unsupported_fallback_default"
# Emitted when an Anthropic-family channel rewrites a manual
# ``enabled`` decision to ``adaptive`` (manual extended thinking is
# deprecated on Claude 4.6 and rejected with 400 on Opus 4.7+).
AUDIT_THINKING_ENABLED_TO_ADAPTIVE = "thinking_resolution=enabled_normalized_to_adaptive"
# Emitted when an explicit ``disabled`` request hits a model that cannot
# turn thinking off (``thinking_forced`` or ``supports_thinking_disabled``
# false): thinking stays on instead of failing the call.
AUDIT_THINKING_DISABLED_COERCED = "thinking_resolution=disabled_coerced_to_enabled"
# Emitted when an explicit ``disabled`` request hits a model with no thinking
# surface: nothing is sent (vendor default) instead of failing the call.
AUDIT_THINKING_DISABLED_UNSUPPORTED_NOOP = "thinking_resolution=disabled_unsupported_noop"
AUDIT_THINKING_DISABLED_TO_BETWEEN_TOOLS = (
    "thinking_resolution=disabled_normalized_to_between_tools"
)

# Audit tag emitted when ``apply_thinking_effort`` suppresses all effort
# sources because the caller explicitly sent ``thinking={"type":"disabled"}``.
AUDIT_THINKING_DISABLED_SUPPRESS_EFFORT = "thinking-disabled-suppress-effort"

# Legal ``thinking.type`` literals accepted by the gate. Anything else
# raises ``VALIDATION_ERROR`` so callers cannot smuggle an undocumented
# state through.
_LEGAL_THINKING_TYPES: frozenset[str] = frozenset(
    {THINKING_TYPE_ENABLED, THINKING_TYPE_DISABLED, THINKING_TYPE_ADAPTIVE}
)


@dataclass(slots=True)
class ThinkingCapability:
    """Model-level thinking capability snapshot used by the gate.

    Constructed from :class:`app.domain.models.relay_context.RelayContext`
    or :class:`app.services.model_registry_service.RegisteredModel`. Both
    surfaces carry the same flags so the gating contract is identical
    regardless of where the request is admitted.
    """

    supports_thinking: bool = False
    supports_thinking_disabled: bool = False
    thinking_forced: bool = False
    default_thinking: bool = False

    @classmethod
    def from_relay_context(cls, context: Any) -> "ThinkingCapability":
        """Project capability flags from a :class:`RelayContext`-shaped object.

        Defensive against test fixtures that omit the new fields: any
        attribute lookup fallback to ``False`` so the gate falls back to
        "no thinking surface" in legacy paths instead of raising.
        """
        return cls(
            supports_thinking=bool(getattr(context, "supports_thinking", False)),
            supports_thinking_disabled=bool(getattr(context, "supports_thinking_disabled", False)),
            thinking_forced=bool(getattr(context, "thinking_forced", False)),
            default_thinking=bool(getattr(context, "default_thinking", False)),
        )

    @property
    def disable_forbidden(self) -> bool:
        """Whether a thinking-capable model must keep thinking on."""
        return self.supports_thinking and (
            self.thinking_forced or not self.supports_thinking_disabled
        )


def coerce_forbidden_disabled_thinking(thinking: Any, capability: ThinkingCapability) -> Any:
    """Rewrite ``{"type":"disabled"}`` to ``{"type":"enabled"}`` when the model cannot disable.

    Run before :func:`apply_thinking_effort` so the effort menu default
    still applies to the coerced request. Every other value is returned
    unchanged; :func:`gate_thinking` stays the validation point.
    """
    if capability.disable_forbidden and _request_thinking_is_disabled(thinking):
        return {THINKING_KEY_TYPE: THINKING_TYPE_ENABLED}
    return thinking


@dataclass(slots=True)
class ThinkingDecision:
    """Outcome of a single :func:`gate_thinking` call.

    :ivar resolution: one of the ``RESOLUTION_*`` literals exported by
        this module. Reflects what the provider builder should do
        downstream:

        * ``vendor_default`` — do not send any thinking field upstream.
        * ``enabled``        — call provider's ``normalize_thinking`` with
                               ``{"type":"enabled", ...}``.
        * ``adaptive``       — anthropic builder emits ``{type:adaptive}``
                               + ``output_config.effort``; non-anthropic
                               builders translate to ``enabled``.
        * ``disabled``       — call provider's ``normalize_thinking`` with
                               ``{"type":"disabled", ...}``.

    :ivar thinking_payload: the (possibly-normalised) ``thinking`` value to
        forward to provider-specific ``normalize_thinking``. ``None`` when
        ``resolution=="vendor_default"``.
    :ivar audit: audit tag describing the gating decision. Always at
        least one entry; provider builders append their own audit tags
        on top of this base.
    """

    resolution: str
    thinking_payload: dict[str, Any] | None
    audit: list[str]


def gate_thinking(
    thinking: Any,
    capability: ThinkingCapability,
    *,
    provider_label: str,
) -> ThinkingDecision:
    """Apply the model-level capability gate before vendor-specific transcoding.

    Implements the matrix §2.3 decision table. Raises
    :class:`NonRetryableProviderException` when the request is incompatible
    with the model capability so the application layer fails fast (no
    upstream HTTP call gets issued).

    :param thinking: raw ``LlmRequest.thinking`` value (``None`` /
        ``{"type":"enabled"|"disabled", ...}``). Anything else is
        rejected as a validation error rather than silently ignored.
    :param capability: model-level capability snapshot.
    :param provider_label: short provider name (``"zai"``, ``"qwen"``,
        ...) embedded in error / audit strings so logs identify the
        rejecting provider.
    :return: :class:`ThinkingDecision` describing what the provider
        builder should do next.
    :raises NonRetryableProviderException: when the request asks for a
        thinking state the model does not support.
    """
    if thinking is None:
        return ThinkingDecision(
            resolution=RESOLUTION_VENDOR_DEFAULT,
            thinking_payload=None,
            audit=[AUDIT_THINKING_VENDOR_DEFAULT],
        )

    if not isinstance(thinking, dict):
        raise NonRetryableProviderException(
            message=(
                f"{provider_label} thinking field must be null or "
                f"{{'type':'enabled'|'adaptive'|'disabled'}}; "
                f"got {type(thinking).__name__}"
            ),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=400,
        )

    raw_type = thinking.get(THINKING_KEY_TYPE)
    type_str = raw_type.lower() if isinstance(raw_type, str) and raw_type else None
    if type_str not in _LEGAL_THINKING_TYPES:
        raise NonRetryableProviderException(
            message=(
                f"{provider_label} thinking.type must be "
                f"'enabled', 'adaptive' or 'disabled'; got {raw_type!r}"
            ),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=400,
        )

    if type_str == THINKING_TYPE_DISABLED:
        if not capability.supports_thinking:
            # No thinking surface: "off" is already the state; send nothing.
            return ThinkingDecision(
                resolution=RESOLUTION_VENDOR_DEFAULT,
                thinking_payload=None,
                audit=[AUDIT_THINKING_DISABLED_UNSUPPORTED_NOOP],
            )
        if capability.disable_forbidden:
            return ThinkingDecision(
                resolution=RESOLUTION_ENABLED,
                thinking_payload={THINKING_KEY_TYPE: THINKING_TYPE_ENABLED},
                audit=[AUDIT_THINKING_DISABLED_COERCED, AUDIT_THINKING_ENABLED],
            )
        return ThinkingDecision(
            resolution=RESOLUTION_DISABLED,
            thinking_payload=dict(thinking),
            audit=[AUDIT_THINKING_DISABLED],
        )

    if type_str == THINKING_TYPE_ADAPTIVE:
        # Adaptive is a *hint* not an *assertion* — when the model has
        # no thinking surface at all, we silently downgrade to
        # ``vendor_default`` instead of raising. The audit tag tracks
        # the downgrade so observability dashboards can flag misuse.
        if not capability.supports_thinking:
            return ThinkingDecision(
                resolution=RESOLUTION_VENDOR_DEFAULT,
                thinking_payload=None,
                audit=[AUDIT_THINKING_ADAPTIVE_FALLBACK],
            )
        return ThinkingDecision(
            resolution=RESOLUTION_ADAPTIVE,
            thinking_payload=dict(thinking),
            audit=[AUDIT_THINKING_ADAPTIVE],
        )

    # type_str == THINKING_TYPE_ENABLED
    if not capability.supports_thinking:
        raise NonRetryableProviderException(
            message=(
                f"{provider_label} model does not expose a thinking surface; "
                "thinking={'type':'enabled'} is not permitted "
                "(supports_thinking=false)"
            ),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=400,
        )
    return ThinkingDecision(
        resolution=RESOLUTION_ENABLED,
        thinking_payload=dict(thinking),
        audit=[AUDIT_THINKING_ENABLED],
    )


# Providers that natively support the ``adaptive`` thinking state.
# Non-anthropic providers translate the request to ``enabled`` because
# they do not expose an adaptive wire surface.
_ANTHROPIC_ADAPTIVE_PROVIDERS: frozenset[ProviderEnum] = frozenset(
    {
        ProviderEnum.ANTHROPIC,
        ProviderEnum.GENERAL_MESSAGES,
        ProviderEnum.SIMPLETEST_MESSAGES,
    }
)


def disables_manual_enabled(provider: ProviderEnum) -> bool:
    """Whether *provider* silently rewrites manual ``enabled`` thinking to adaptive.

    The Anthropic-family Claude channels drop ``budget_tokens`` before it
    reaches upstream (see :func:`normalize_enabled_to_adaptive`), so any
    application-layer ``budget_tokens`` validation is moot for them — the
    field never makes it to the vendor.
    """
    return provider in _ANTHROPIC_ADAPTIVE_PROVIDERS


def normalize_enabled_to_adaptive(
    decision: ThinkingDecision,
    provider: ProviderEnum,
) -> ThinkingDecision:
    """Rewrite a manual ``enabled`` decision to ``adaptive`` for Claude channels.

    Manual extended thinking (``thinking={"type":"enabled","budget_tokens":N}``)
    is deprecated on Claude Sonnet/Opus 4.6 and **rejected with a 400**
    on Opus 4.7+ — and some relay gateways tend to hang rather than
    return that 400. The Anthropic-family channels therefore disable
    ``enabled`` wholesale: any ``RESOLUTION_ENABLED`` is rewritten to a
    plain ``{"type":"adaptive"}`` payload (``budget_tokens`` dropped),
    letting the model pick its own thinking depth. Effort still flows
    through the caller's ``reasoning_effort`` (resolved against the
    ``thinking_efforts`` menu) via the builder's ``output_config.effort``
    path.

    Non-Anthropic providers and non-``enabled`` decisions are returned
    unchanged, so this is a no-op outside the Claude channels.
    """
    if provider not in _ANTHROPIC_ADAPTIVE_PROVIDERS:
        return decision
    if decision.resolution != RESOLUTION_ENABLED:
        return decision
    return ThinkingDecision(
        resolution=RESOLUTION_ADAPTIVE,
        thinking_payload={THINKING_KEY_TYPE: THINKING_TYPE_ADAPTIVE},
        audit=[*decision.audit, AUDIT_THINKING_ENABLED_TO_ADAPTIVE],
    )


def normalize_disabled_for_claude(
    decision: ThinkingDecision,
    provider: ProviderEnum,
    provider_model: str | None,
) -> ThinkingDecision:
    """Rewrite a ``disabled`` decision to ``between_tools`` where the data asks for it.

    The model list lives in the capability data (``thinking_off:
    between_tools``). Only Anthropic-shaped sites carry ``thinking.type``,
    so the data is read for those provider types only.
    """
    if provider not in _ANTHROPIC_ADAPTIVE_PROVIDERS:
        return decision
    if decision.resolution != RESOLUTION_DISABLED:
        return decision
    if thinking_off_for_model(provider.value, provider_model) != THINKING_OFF_BETWEEN_TOOLS:
        return decision
    return ThinkingDecision(
        resolution=RESOLUTION_DISABLED,
        thinking_payload={THINKING_KEY_TYPE: THINKING_TYPE_BETWEEN_TOOLS},
        audit=[*decision.audit, AUDIT_THINKING_DISABLED_TO_BETWEEN_TOOLS],
    )


@dataclass(slots=True)
class ThinkingEffortApplied:
    """Result of resolving the request's effort selection against the menu.

    :ivar thinking: ``LlmRequest.thinking`` value forwarded to downstream
        :func:`gate_thinking` unchanged. The applier never modifies the
        request's thinking flag — caller sovereignty over the matrix
        gate is preserved.
    :ivar reasoning_effort: provider-facing effort hint when the resolved
        option's ``wire`` carries a string (``effort`` /
        ``reasoning_effort`` fields). ``None`` when no string effort
        wire applies (toggle-only options or budget-shaped wires).
    :ivar thinking_budget: integer wire value (Qwen ``thinking_budget``).
        ``None`` when the wire is not budget-shaped.
    :ivar option: the resolved :class:`ThinkingEffortOption` (the menu
        entry matching ``request.reasoning_effort``, or the menu default
        when unset/unknown), or ``None`` when the model exposes no menu.
    :ivar audit: free-form audit tags appended to provider-side audit
        accumulators.
    """

    thinking: Any
    reasoning_effort: str | None
    thinking_budget: int | None
    option: ThinkingEffortOption | None
    audit: list[str]


def _request_thinking_is_disabled(request_thinking: Any) -> bool:
    """Return ``True`` iff *request_thinking* is a dict with ``type=disabled``.

    Only the canonical ``{"type": "disabled"}`` dict form is accepted.
    Non-dict payloads (``None``, strings, etc.) return ``False`` so that
    ``gate_thinking()`` remains the sole rejection point for malformed
    thinking values — avoiding two independent validation surfaces with
    potentially-inconsistent contracts.
    """
    if not isinstance(request_thinking, dict):
        return False
    raw = request_thinking.get(THINKING_KEY_TYPE)
    return isinstance(raw, str) and raw.lower() == THINKING_TYPE_DISABLED


def _resolve_effort_option(
    request_reasoning_effort: str | None,
    efforts: list[ThinkingEffortOption],
) -> tuple[ThinkingEffortOption | None, list[str]]:
    """Resolve the caller's effort id against the menu (migration 032).

    Resolution:
      * empty menu → ``(None, [])`` (model exposes no effort surface).
      * ``reasoning_effort`` matches a menu id → that option, tagged
        ``thinking_effort_applied``.
      * ``reasoning_effort`` unset or absent from the menu → the menu's
        default option (``is_default``, or first as fallback), tagged
        ``thinking_effort_defaulted``. Unknown ids fall back leniently
        rather than raising, matching the "hint, not assertion" contract.
    """
    if not efforts:
        return None, []
    requested = (request_reasoning_effort or "").strip()
    if requested:
        for option in efforts:
            if option.id == requested:
                return option, [f"{AUDIT_THINKING_EFFORT_APPLIED}={option.id}"]
    fallback = default_thinking_effort(efforts)
    if fallback is None:
        return None, []
    return fallback, [f"{AUDIT_THINKING_EFFORT_DEFAULTED}={fallback.id}"]


def apply_thinking_effort(
    request_thinking: Any,
    request_reasoning_effort: str | None,
    efforts: list[ThinkingEffortOption],
    provider: ProviderEnum,
    *,
    provider_label: str | None = None,
) -> ThinkingEffortApplied:
    """Resolve the request's effort selection against the model's menu.

    **Thinking status precedes effort injection** — when the caller
    explicitly sends ``thinking={"type":"disabled"}``, the applier
    short-circuits and returns ``reasoning_effort=None`` /
    ``thinking_budget=None`` regardless of any menu wire or
    ``request.reasoning_effort``. This prevents contradictory
    combinations (e.g. DeepSeek rejects ``thinking.disabled +
    reasoning_effort``) and enforces the invariant: *disabled means no
    reasoning cost at all*.

    Migration 032 moved effort selection back to request time:
    ``request.reasoning_effort`` is an *id selector* into the model's
    ``thinking_efforts`` menu. The applier resolves it via
    :func:`_resolve_effort_option` (default fallback on unset/unknown)
    and unpacks the selected option's wire:

    * empty menu → no effort wire; the caller's
      ``request.reasoning_effort`` flows through unchanged so models
      with no effort surface keep working.
    * ``option.wire is None`` → toggle-only option (e.g. Moonshot
      "默认思考"). No effort field is added; only the on/off matrix
      governs whether the upstream receives a thinking payload.
    * ``wire.field`` is ``effort`` / ``reasoning_effort`` → the wire
      string is surfaced via ``applied.reasoning_effort`` for provider
      builders that map either field.
    * ``wire.field`` is ``thinking_budget`` → exposed via
      ``applied.thinking_budget`` for the Qwen budget surface.

    :param provider: kept for signature symmetry with the matrix gate;
        not consulted (effort resolution is provider-agnostic).
    :param provider_label: optional override for the provider name in
        audit / error messages; unused while the applier never raises.
    """

    _ = provider  # provider-agnostic resolution; kept for call symmetry.
    _ = provider_label

    option, audit = _resolve_effort_option(request_reasoning_effort, efforts)

    # ── Thinking-disabled short-circuit ──────────────────────────────
    # Disabled takes absolute priority: suppress ALL effort sources
    # (menu wire, request.reasoning_effort) so no provider ever receives
    # a contradictory disabled+effort combination.
    if _request_thinking_is_disabled(request_thinking):
        suppress_audit: list[str] = [AUDIT_THINKING_DISABLED_SUPPRESS_EFFORT]
        if option is not None:
            suppress_audit.append(f"{AUDIT_THINKING_EFFORT_APPLIED}={option.id}")
        return ThinkingEffortApplied(
            thinking=request_thinking,
            reasoning_effort=None,
            thinking_budget=None,
            option=option,
            audit=suppress_audit,
        )

    if option is None:
        return ThinkingEffortApplied(
            thinking=request_thinking,
            reasoning_effort=request_reasoning_effort,
            thinking_budget=None,
            option=None,
            audit=audit,
        )

    wire = option.wire
    if wire is None:
        return ThinkingEffortApplied(
            thinking=request_thinking,
            reasoning_effort=None,
            thinking_budget=None,
            option=option,
            audit=audit,
        )

    if wire.field in (
        THINKING_EFFORTS_WIRE_FIELD_EFFORT,
        THINKING_EFFORTS_WIRE_FIELD_REASONING_EFFORT,
        THINKING_EFFORTS_WIRE_FIELD_NESTED_REASONING_EFFORT,
        THINKING_EFFORTS_WIRE_FIELD_THINKING_EFFORT,
    ):
        return ThinkingEffortApplied(
            thinking=request_thinking,
            reasoning_effort=str(wire.value),
            thinking_budget=None,
            option=option,
            audit=audit,
        )

    if wire.field == THINKING_EFFORTS_WIRE_FIELD_THINKING_BUDGET:
        return ThinkingEffortApplied(
            thinking=request_thinking,
            reasoning_effort=None,
            thinking_budget=int(wire.value),
            option=option,
            audit=audit,
        )

    # Unknown wire field — defensive fallback. The parser rejects this
    # shape on write but a future field landing in the DB before the
    # provider builder learns the mapping should never abort the call.
    return ThinkingEffortApplied(
        thinking=request_thinking,
        reasoning_effort=request_reasoning_effort,
        thinking_budget=None,
        option=option,
        audit=audit,
    )


def resolve_menu_authoritative_effort(
    applied: ThinkingEffortApplied,
    fallback_ladder: Callable[[str | None], str | None],
) -> str | None:
    """Resolve the upstream effort wire, menu-authoritative (migration 032).

    The ``thinking_efforts`` menu is the single source of truth for which
    effort tiers a model supports. ``applied.option is not None`` means the
    effort wire was resolved from that menu — the model has *already
    declared* it supports this tier, so the value is forwarded verbatim and
    MUST NOT be run through any provider downgrade ladder (doing so would,
    e.g., collapse Opus 4.7's native ``xhigh`` to ``high`` using the
    sonnet-class ladder).

    Only the no-menu path (``option is None``: legacy passthrough of a raw
    ``request.reasoning_effort``) is defensively downgraded via
    ``fallback_ladder``, which each provider injects (no cross-provider
    coupling).
    """
    if applied.option is not None:
        return applied.reasoning_effort
    return fallback_ladder(applied.reasoning_effort)


def resolve_anthropic_thinking_display(configured: str | None) -> str:
    """Resolve the upstream ``thinking.display`` value for Anthropic-family builders.

    Scheme B (migration 035): ``NULL`` in ``model_config.thinking_display``
    defaults to ``summarized`` so new thinking-capable Claude models return
    thinking content without per-model onboarding. Explicit ``omitted``
    lets operators suppress thinking blocks for latency-sensitive traffic.
    """
    if configured is None:
        return THINKING_DISPLAY_SUMMARIZED
    return configured


def apply_thinking_display(
    payload: dict[str, Any] | None,
    display: str | None,
) -> dict[str, Any] | None:
    """Inject ``display`` into an Anthropic ``thinking`` payload when appropriate.

    Skips injection when *payload* is ``None``, when *display* is unset,
    or when the payload already carries an explicit ``display`` key.
    ``thinking={"type":"disabled"}`` is returned unchanged — display only
    applies to active thinking surfaces (``enabled`` / ``adaptive``).
    """
    if payload is None or display is None:
        return payload
    raw_type = payload.get(THINKING_KEY_TYPE)
    if isinstance(raw_type, str) and raw_type.lower() == THINKING_TYPE_DISABLED:
        return payload
    if THINKING_KEY_DISPLAY in payload:
        return payload
    return {**payload, THINKING_KEY_DISPLAY: display}


__all__ = [
    "AUDIT_THINKING_ADAPTIVE",
    "AUDIT_THINKING_ADAPTIVE_FALLBACK",
    "AUDIT_THINKING_DISABLED",
    "AUDIT_THINKING_DISABLED_COERCED",
    "AUDIT_THINKING_DISABLED_SUPPRESS_EFFORT",
    "AUDIT_THINKING_DISABLED_TO_BETWEEN_TOOLS",
    "AUDIT_THINKING_DISABLED_UNSUPPORTED_NOOP",
    "AUDIT_THINKING_ENABLED",
    "AUDIT_THINKING_ENABLED_TO_ADAPTIVE",
    "AUDIT_THINKING_VENDOR_DEFAULT",
    "RESOLUTION_ADAPTIVE",
    "RESOLUTION_DISABLED",
    "RESOLUTION_ENABLED",
    "RESOLUTION_VENDOR_DEFAULT",
    "THINKING_TYPE_ADAPTIVE",
    "THINKING_TYPE_BETWEEN_TOOLS",
    "THINKING_TYPE_DISABLED",
    "THINKING_TYPE_ENABLED",
    "ThinkingCapability",
    "ThinkingDecision",
    "ThinkingEffortApplied",
    "apply_thinking_display",
    "apply_thinking_effort",
    "coerce_forbidden_disabled_thinking",
    "disables_manual_enabled",
    "gate_thinking",
    "normalize_disabled_for_claude",
    "normalize_enabled_to_adaptive",
    "resolve_anthropic_thinking_display",
    "resolve_menu_authoritative_effort",
]
