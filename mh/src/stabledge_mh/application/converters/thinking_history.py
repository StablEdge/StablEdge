"""
Shared rule for Claude thinking-history blocks on OpenAI-shaped bridges.

``thinking`` / ``redacted_thinking`` blocks carry the Anthropic-side chain of
thought (and an Anthropic-only signature or opaque blob). OpenAI-shaped
upstreams (Responses ``input`` / Chat Completions ``messages``) cannot accept
them as content parts, and the gateway cannot rebuild a valid upstream
reasoning item from them. The bridges therefore drop them **in every role**:

- in ``assistant`` history this is the normal multi-turn case and is silent;
- in any other role (``user`` / ``system``) it means the caller assembled the
  history incorrectly. The block is still dropped so the turn stays valid, and
  one WARNING line records the roles and counts (never the text) for tracing.

Provider-neutral: the rule depends only on the Claude block type and role.
"""

from __future__ import annotations

from collections import Counter

from stabledge_mh.infra.logging.logger import get_logger

logger = get_logger("model_hub.messages")

DROPPED_HISTORY_BLOCK_TYPES: frozenset[str] = frozenset({"thinking", "redacted_thinking"})

_ROLE_ASSISTANT = "assistant"


def log_unexpected_thinking_drops(
    dropped_by_role: Counter[str],
    *,
    target: str,
    model: str | None,
    trace_id: str | None,
    request_id: str | None,
) -> None:
    """
    Emit one WARNING when thinking blocks were dropped outside ``assistant`` history.

    :param dropped_by_role: number of dropped thinking blocks per Claude role.
    :param target: bridge label for the log line (``responses`` / ``chat_completions``).
    :param model: requested model id (for correlation only).
    :param trace_id: request trace id.
    :param request_id: request id.
    """
    if not any(n for role, n in dropped_by_role.items() if role != _ROLE_ASSISTANT):
        return
    logger.warning(
        "thinking history dropped from non-assistant messages target=%s model=%s "
        "dropped_by_role=%s trace_id=%s request_id=%s",
        target,
        model,
        dict(sorted(dropped_by_role.items())),
        trace_id,
        request_id,
    )


__all__ = [
    "DROPPED_HISTORY_BLOCK_TYPES",
    "log_unexpected_thinking_drops",
]
