"""``max_tokens`` when neither the caller nor the model sets it (P-036b, P-040).

Order of the value sent upstream: the user's ``max_output_tokens`` on the
model, else the declared cap (both reach builders as the request value
through ``RegisteredModel.effective_max_tokens``), else the rule below. The
rule follows the wire protocol, never the provider or the model name:

* Protocols where the field is optional (OpenAI-compatible chat completions
  and responses): leave it out; the upstream applies its own default.
* Protocols where it is required (Anthropic-style messages): half of the
  model's context window (:func:`fallback_max_tokens`); a model without a
  known window is estimated at :data:`ESTIMATED_CONTEXT_WINDOW_TOKENS`.
  Thinking counts against this total; no extra room is added for it.

A thinking ``budget_tokens`` must stay below ``max_tokens`` on those
protocols: :func:`fit_thinking_budget` lowers a budget that does not fit.

Before sending, a value is also kept within what the window leaves after the
estimated input (:func:`clip_to_context`), so an upstream that checks
``input + max_tokens <= context`` does not reject it. The clip never goes
below :data:`CLIP_FLOOR_TOKENS`; with less room the value is sent as is and the
upstream decides (overflow or ``max_tokens`` retry).

``0`` is a legal value (prompt-cache warm-up) and is always kept.
"""

from __future__ import annotations

from typing import Any, Final

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException

# Context window assumed when a model declares none. Me uses the same number
# (``ME_ESTIMATED_CONTEXT_WINDOW``); the two must stay equal.
ESTIMATED_CONTEXT_WINDOW_TOKENS: Final[int] = 128_000
# The fallback output cap is the context window divided by this.
CONTEXT_WINDOW_OUTPUT_DIVISOR: Final[int] = 2
# Smallest thinking budget the messages protocol accepts.
THINKING_BUDGET_MIN_TOKENS: Final[int] = 1024
# Output kept for the answer when a thinking budget is lowered to fit.
ANSWER_RESERVE_TOKENS: Final[int] = 1024
# Smallest value a context clip produces (room for a minimal thinking budget
# plus the answer reserve).
CLIP_FLOOR_TOKENS: Final[int] = THINKING_BUDGET_MIN_TOKENS + ANSWER_RESERVE_TOKENS
_BUDGET_KEY: Final[str] = "budget_tokens"
_VALIDATION_STATUS: Final[int] = 400


def put_optional_max_tokens(body: dict[str, Any], key: str, value: int | None) -> None:
    """Write ``value`` under ``key`` unless it is ``None`` (optional-field protocols)."""
    if value is not None:
        body[key] = int(value)


def fallback_max_tokens(context_window: int | None) -> int:
    """Half the context window; the estimated window when it is unknown."""
    window = context_window if _positive_int(context_window) else None
    return (window or ESTIMATED_CONTEXT_WINDOW_TOKENS) // CONTEXT_WINDOW_OUTPUT_DIVISOR


def clip_to_context(value: int, context_window: int | None, input_tokens: int | None) -> int:
    """``min(value, window - input)`` when both are known and the room is at least the floor."""
    if not (_positive_int(context_window) and _positive_int(input_tokens)):
        return value
    room = int(context_window) - int(input_tokens)  # type: ignore[arg-type]
    if room < CLIP_FLOOR_TOKENS or value <= room:
        return value
    return room


def required_max_tokens(
    value: int | None,
    context_window: int | None = None,
    input_tokens: int | None = None,
) -> int:
    """The value to send where the protocol requires the field.

    :param value: the request's ``max_tokens`` (``None``: neither the caller,
        the user nor the model data set it).
    :param context_window: the model's context window, if known.
    :param input_tokens: estimated input tokens of the request, if known.
    """
    chosen = int(value) if value is not None else fallback_max_tokens(context_window)
    if chosen <= 0:
        return chosen
    return clip_to_context(chosen, context_window, input_tokens)


def fit_thinking_budget(thinking: Any, max_tokens: int) -> Any:
    """Lower a ``budget_tokens`` that does not stay below ``max_tokens``.

    The budget becomes ``max_tokens - ANSWER_RESERVE_TOKENS``. When that is
    below the protocol minimum the call cannot think within the cap: a local
    400 says so instead of silently dropping the thinking. ``0`` (cache
    warm-up) is left to the upstream.
    """
    budget = thinking_budget_tokens(thinking)
    if budget is None or max_tokens <= 0 or budget < max_tokens:
        return thinking
    fitted = max_tokens - ANSWER_RESERVE_TOKENS
    if fitted < THINKING_BUDGET_MIN_TOKENS:
        raise NonRetryableProviderException(
            message=(
                f"max_tokens {max_tokens} leaves no room for a thinking budget; it must be "
                f"at least {THINKING_BUDGET_MIN_TOKENS + ANSWER_RESERVE_TOKENS} "
                "with thinking on"
            ),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=_VALIDATION_STATUS,
        )
    return {**thinking, _BUDGET_KEY: fitted}


def thinking_budget_tokens(thinking: object) -> int | None:
    """``budget_tokens`` of an Anthropic-shaped thinking payload; ``None`` when absent."""
    if not isinstance(thinking, dict):
        return None
    raw = thinking.get(_BUDGET_KEY)
    if not _positive_int(raw):
        return None
    return int(raw)  # type: ignore[arg-type]


def _positive_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


__all__ = [
    "ANSWER_RESERVE_TOKENS",
    "CLIP_FLOOR_TOKENS",
    "CONTEXT_WINDOW_OUTPUT_DIVISOR",
    "ESTIMATED_CONTEXT_WINDOW_TOKENS",
    "THINKING_BUDGET_MIN_TOKENS",
    "clip_to_context",
    "fallback_max_tokens",
    "fit_thinking_budget",
    "put_optional_max_tokens",
    "required_max_tokens",
    "thinking_budget_tokens",
]
