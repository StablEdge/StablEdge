"""Flatten OpenAI-chat-shaped ``usage`` blocks into the gateway's canonical axes.

Shared by the Chat Completions adapters whose upstream answers in the OpenAI
chat shape (``prompt_tokens`` / ``completion_tokens`` plus the optional
``completion_tokens_details.reasoning_tokens`` and
``prompt_tokens_details.cached_tokens``). Before this helper each adapter kept
only input / output / total, so reasoning and cache-hit counts never reached
the usage row (P-019).

``input_tokens`` keeps the upstream semantics (it *includes* cache reads);
callers record it with ``input_tokens_include_cache=True``.

:func:`accumulate_usage` sums several upstream calls of one gateway request
(the adapter-internal built-in tool rounds), so every billed round is recorded.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.services.cache_usage import merge_cache_usage
from stabledge_mh.services.reasoning_usage import USAGE_KEY_REASONING_TOKENS, merge_reasoning_usage

USAGE_KEY_INPUT_TOKENS = "input_tokens"
USAGE_KEY_OUTPUT_TOKENS = "output_tokens"
USAGE_KEY_TOTAL_TOKENS = "total_tokens"
USAGE_KEY_CACHE_READ_INPUT_TOKENS = "cache_read_input_tokens"
USAGE_KEY_CACHE_CREATION_INPUT_TOKENS = "cache_creation_input_tokens"

# Same precedence as the providers' ``normalize_usage``: an explicit
# ``input_tokens`` / ``output_tokens`` wins over the OpenAI chat names.
_INPUT_ALIASES: tuple[str, ...] = (USAGE_KEY_INPUT_TOKENS, "prompt_tokens")
_OUTPUT_ALIASES: tuple[str, ...] = (USAGE_KEY_OUTPUT_TOKENS, "completion_tokens")

# Token axes that add up across several upstream calls of one request.
SUMMABLE_USAGE_KEYS: tuple[str, ...] = (
    USAGE_KEY_INPUT_TOKENS,
    USAGE_KEY_OUTPUT_TOKENS,
    USAGE_KEY_TOTAL_TOKENS,
    USAGE_KEY_REASONING_TOKENS,
    USAGE_KEY_CACHE_READ_INPUT_TOKENS,
    USAGE_KEY_CACHE_CREATION_INPUT_TOKENS,
)


def _as_int(value: Any) -> int:
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError):
        return 0


def _first_int(payload: Mapping[str, Any], keys: tuple[str, ...]) -> int:
    for key in keys:
        if payload.get(key) is not None:
            return _as_int(payload.get(key))
    return 0


def flatten_openai_chat_usage(payload: object) -> dict[str, int]:
    """Return ``input/output/total/reasoning`` plus cache axes when the upstream sent them.

    :param payload: the upstream ``usage`` object (anything else counts as empty).
    :return: a flat ``dict[str, int]``; missing axes are 0, cache axes only
        appear when non-zero.
    """

    if not isinstance(payload, Mapping):
        return {
            USAGE_KEY_INPUT_TOKENS: 0,
            USAGE_KEY_OUTPUT_TOKENS: 0,
            USAGE_KEY_TOTAL_TOKENS: 0,
            USAGE_KEY_REASONING_TOKENS: 0,
        }
    input_tokens = _first_int(payload, _INPUT_ALIASES)
    output_tokens = _first_int(payload, _OUTPUT_ALIASES)
    total_tokens = _as_int(payload.get(USAGE_KEY_TOTAL_TOKENS)) or input_tokens + output_tokens
    usage: dict[str, int] = {
        USAGE_KEY_INPUT_TOKENS: input_tokens,
        USAGE_KEY_OUTPUT_TOKENS: output_tokens,
        USAGE_KEY_TOTAL_TOKENS: total_tokens,
        USAGE_KEY_REASONING_TOKENS: 0,
    }
    merge_reasoning_usage(usage, payload)
    merge_cache_usage(usage, payload)
    return usage


def accumulate_usage(total: dict[str, Any], part: Mapping[str, Any]) -> None:
    """Add the summable token axes of ``part`` into ``total`` in place."""

    for key in SUMMABLE_USAGE_KEYS:
        if key in part or key in total:
            total[key] = _as_int(total.get(key)) + _as_int(part.get(key))


def usage_has_tokens(usage: Mapping[str, Any] | None) -> bool:
    """True when ``usage`` reports any billed input or output token."""

    if not isinstance(usage, Mapping):
        return False
    return any(
        _as_int(usage.get(key)) > 0
        for key in (USAGE_KEY_TOTAL_TOKENS, USAGE_KEY_INPUT_TOKENS, USAGE_KEY_OUTPUT_TOKENS)
    )


def attach_usage_to_provider_error(exc: BaseException, usage: Mapping[str, Any]) -> None:
    """Let a provider error carry the usage already paid for in this attempt.

    Only gateway provider exceptions without their own ``usage`` are touched,
    and only when ``usage`` reports tokens; the service then records a failed
    usage row (P-019). Other exception types are left alone.
    """

    if not isinstance(exc, (NonRetryableProviderException, RetryableProviderException)):
        return
    if exc.usage is not None or not usage_has_tokens(usage):
        return
    exc.usage = dict(usage)


__all__ = [
    "SUMMABLE_USAGE_KEYS",
    "USAGE_KEY_CACHE_CREATION_INPUT_TOKENS",
    "USAGE_KEY_CACHE_READ_INPUT_TOKENS",
    "USAGE_KEY_INPUT_TOKENS",
    "USAGE_KEY_OUTPUT_TOKENS",
    "USAGE_KEY_TOTAL_TOKENS",
    "accumulate_usage",
    "attach_usage_to_provider_error",
    "flatten_openai_chat_usage",
    "usage_has_tokens",
]
