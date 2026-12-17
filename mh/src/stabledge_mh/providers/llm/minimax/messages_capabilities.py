"""MiniMax Anthropic-compatible Messages: endpoint rules driven by model data.

There is no model-name table here. What one model accepts comes from the
saved model capabilities projected onto :class:`RelayContext`
(``supports_thinking`` / ``supports_thinking_disabled`` / ``thinking_forced``).
When the data declares nothing, the gateway does not guess: the request goes
upstream unchanged and an upstream rejection is passed through as-is.

Endpoint rules (they hold for every model on ``/anthropic/v1/messages``):

* ``thinking.type`` vocabulary is ``adaptive`` / ``disabled``; the endpoint's
  "on" is ``adaptive``. A caller's ``enabled`` (including the gateway's own
  disabled->enabled coercion) means "on", so for every model whose data
  declares thinking it is rewritten to a bare ``adaptive`` instead of being
  rejected. A model whose thinking cannot be turned off accepts ``adaptive``
  only.
* ``tool_choice`` accepts ``auto`` / ``none`` only. A forced choice
  (``any`` / ``tool`` / unknown form) is downgraded to ``auto`` with an audit
  log instead of a local 400, like the other providers' downgrade rules.
* Image / video input is not checked locally: the request carries no
  multimodal capability, and the upstream error is the authority.
"""

from dataclasses import dataclass, replace
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException
from stabledge_mh.domain.models.messages_request import MessagesRequest
from stabledge_mh.domain.models.relay_context import RelayContext

_THINKING_TYPE_ENABLED = "enabled"
_THINKING_TYPE_ADAPTIVE = "adaptive"
_THINKING_TYPE_DISABLED = "disabled"
_TOOL_CHOICE_AUTO = "auto"
_TOOL_CHOICE_ACCEPTED = frozenset({_TOOL_CHOICE_AUTO, "none"})
_TOOL_CHOICE_KEPT_KEYS = ("disable_parallel_tool_use",)


@dataclass(frozen=True, slots=True)
class MiniMaxThinkingRule:
    """Thinking types the endpoint accepts for one model, derived from model data.

    ``allowed_types`` is ``None`` when the data does not declare thinking
    support; then nothing is rewritten or rejected locally.
    """

    allowed_types: frozenset[str] | None

    @property
    def rewrites_enabled_to_adaptive(self) -> bool:
        """Whether ``{"type":"enabled"}`` is rewritten to ``{"type":"adaptive"}``.

        Whenever the data declares thinking: the upstream does not accept
        ``enabled`` on any model, and ``adaptive`` is how this endpoint turns
        thinking on, so a caller's "on" must land as ``adaptive`` rather than
        a local 400.
        """
        return self.allowed_types is not None and _THINKING_TYPE_ADAPTIVE in self.allowed_types


def thinking_rule_for(relay_context: RelayContext) -> MiniMaxThinkingRule:
    """Derive the thinking rule from the capability flags on ``relay_context``."""
    if relay_context.thinking_forced:
        return MiniMaxThinkingRule(frozenset({_THINKING_TYPE_ADAPTIVE}))
    if not relay_context.supports_thinking:
        return MiniMaxThinkingRule(None)
    if relay_context.supports_thinking_disabled:
        return MiniMaxThinkingRule(frozenset({_THINKING_TYPE_DISABLED, _THINKING_TYPE_ADAPTIVE}))
    return MiniMaxThinkingRule(frozenset({_THINKING_TYPE_ADAPTIVE}))


def normalize_messages_request(
    request: MessagesRequest, relay_context: RelayContext
) -> MessagesRequest:
    """Apply the endpoint wire rewrites before validation and body building.

    * models whose data declares thinking: ``{"type":"enabled", ...}`` becomes
      a bare ``{"type":"adaptive"}`` (``budget_tokens`` and other keys dropped);
    * a forced ``tool_choice`` becomes ``auto``.

    The caller's request is never mutated; it is returned as-is when nothing
    changes.
    """
    thinking = _normalize_thinking(request.thinking, thinking_rule_for(relay_context))
    tool_choice = downgrade_tool_choice(request.tool_choice)
    if thinking is request.thinking and tool_choice is request.tool_choice:
        return request
    return replace(request, thinking=thinking, tool_choice=tool_choice)


def downgrade_tool_choice(tool_choice: Any) -> Any:
    """Return ``tool_choice`` unchanged when accepted, else its ``auto`` form."""
    if tool_choice is None:
        return None
    if isinstance(tool_choice, dict):
        if tool_choice.get("type") in _TOOL_CHOICE_ACCEPTED:
            return tool_choice
        downgraded: dict[str, Any] = {"type": _TOOL_CHOICE_AUTO}
        for key in _TOOL_CHOICE_KEPT_KEYS:
            if key in tool_choice:
                downgraded[key] = tool_choice[key]
        return downgraded
    if tool_choice in _TOOL_CHOICE_ACCEPTED:
        return tool_choice
    return _TOOL_CHOICE_AUTO


def validate_messages_request(request: MessagesRequest, relay_context: RelayContext) -> None:
    """Reject only what the model data says the endpoint refuses."""
    rule = thinking_rule_for(relay_context)
    if rule.allowed_types is None:
        return
    thinking = request.thinking
    if not isinstance(thinking, dict):
        return
    if thinking.get("type") not in rule.allowed_types:
        allowed = ", ".join(sorted(rule.allowed_types))
        raise _validation_error(f"MiniMax Messages thinking.type must be one of: {allowed}")


def _normalize_thinking(
    thinking: dict[str, Any] | None, rule: MiniMaxThinkingRule
) -> dict[str, Any] | None:
    if not rule.rewrites_enabled_to_adaptive or not isinstance(thinking, dict):
        return thinking
    raw_type = thinking.get("type")
    if not isinstance(raw_type, str) or raw_type.lower() != _THINKING_TYPE_ENABLED:
        return thinking
    return {"type": _THINKING_TYPE_ADAPTIVE}


def _validation_error(message: str) -> NonRetryableProviderException:
    return NonRetryableProviderException(
        message=message,
        code=ErrorCodeEnum.VALIDATION_ERROR,
        status_code=400,
    )
