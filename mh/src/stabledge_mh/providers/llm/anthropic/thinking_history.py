"""Anthropic-bound normalization of ``thinking`` blocks in conversation history.

The unified ``/v1/messages`` surface lets clients replay assistant turns that
were produced by *any* provider. Anthropic, however, only accepts ``thinking``
blocks that carry the opaque ``signature`` it issued for that exact model
family; anything else is rejected with a 400 before generation starts::

    messages.N.content.0.thinking.signature: Field required
    messages.N.content.0: Invalid `signature` in `thinking` block

Neither condition is something the client can fix — the signature is a
provider-private artifact — so the gateway owns the translation:

* signed ``thinking`` / ``redacted_thinking`` blocks are forwarded untouched
  (same-model continuation keeps its reasoning context);
* unsigned ``thinking`` blocks (produced by another provider, or by a relay
  that dropped the signature) are removed before the call — Anthropic has no
  wire shape for "foreign" reasoning, and surfacing hidden reasoning as user
  visible ``text`` would change the conversation semantics;
* when Anthropic still rejects the signature (block produced by a different
  Claude model / relay), the adapter retries once with every reasoning block
  removed (see :func:`strip_thinking_history`).

Text, ``tool_use`` and ``tool_result`` blocks are never touched so the
tool-call pairing invariants stay intact.
"""

from __future__ import annotations

from collections import Counter
from copy import deepcopy
from dataclasses import dataclass
from typing import Any

BLOCK_TYPE_THINKING = "thinking"
BLOCK_TYPE_REDACTED_THINKING = "redacted_thinking"
_REASONING_BLOCK_TYPES = frozenset({BLOCK_TYPE_THINKING, BLOCK_TYPE_REDACTED_THINKING})

_ROLE_KEY = "role"
_CONTENT_KEY = "content"
_TYPE_KEY = "type"
_SIGNATURE_KEY = "signature"
_DATA_KEY = "data"
_ROLE_ASSISTANT = "assistant"

# Substrings Anthropic uses when it refuses a replayed thinking block. Matched
# case-insensitively against the upstream error body.
_SIGNATURE_REJECTION_MARKERS: tuple[tuple[str, ...], ...] = (
    ("thinking.signature", "field required"),
    ("invalid `signature`", "thinking"),
    ("invalid signature", "thinking"),
    ("thinking", "signature", "invalid"),
)


@dataclass(slots=True, frozen=True)
class ThinkingHistoryReport:
    """Summary of what :func:`sanitize_thinking_history` changed."""

    dropped_unsigned_blocks: int = 0
    dropped_misplaced_blocks: int = 0
    dropped_empty_messages: int = 0

    @property
    def changed(self) -> bool:
        return bool(
            self.dropped_unsigned_blocks
            or self.dropped_misplaced_blocks
            or self.dropped_empty_messages
        )


def sanitize_thinking_history(
    messages: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], ThinkingHistoryReport]:
    """Return ``messages`` with only Anthropic-replayable reasoning blocks.

    * assistant ``thinking`` with a non-empty ``signature`` → kept;
    * assistant ``redacted_thinking`` with ``data`` → kept;
    * assistant ``thinking`` without a signature → dropped;
    * reasoning blocks on non-assistant turns → dropped (Anthropic rejects
      them regardless of signature);
    * an assistant message whose block list becomes empty → dropped
      (Anthropic rejects empty ``content`` arrays).
    """
    return _rewrite_history(messages, keep_signed=True)


def strip_thinking_history(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return ``messages`` with every ``thinking`` / ``redacted_thinking`` block removed.

    Fallback for the "signature issued by another model" case, where the
    gateway cannot tell locally which blocks are still valid.
    """
    rewritten, _ = _rewrite_history(messages, keep_signed=False)
    return rewritten


def drop_non_assistant_thinking(
    messages: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], Counter[str]]:
    """Remove ``thinking`` / ``redacted_thinking`` blocks from non-assistant turns.

    Protocol rule, not a provider rule: the Messages API only allows reasoning
    blocks in ``assistant`` turns, so a misplaced block can only make the
    upstream reject the call. Assistant turns are returned untouched (signature
    handling stays with :func:`sanitize_thinking_history`). A non-assistant
    message whose block list becomes empty is dropped, since empty ``content``
    arrays are rejected as well. Input messages are never mutated; when nothing
    is dropped the original list object is returned.

    :param messages: Claude-shaped ``messages`` array.
    :return: rewritten messages and the number of dropped blocks per role.
    """
    dropped_by_role: Counter[str] = Counter()
    rewritten: list[dict[str, Any]] = []
    for message in messages:
        if not isinstance(message, dict):
            rewritten.append(message)
            continue
        role = str(message.get(_ROLE_KEY) or "")
        content = message.get(_CONTENT_KEY)
        if (
            role == _ROLE_ASSISTANT
            or not isinstance(content, list)
            or not any(_is_reasoning_block(b) for b in content)
        ):
            rewritten.append(message)
            continue
        kept_blocks = [b for b in content if not _is_reasoning_block(b)]
        dropped_by_role[role or "user"] += len(content) - len(kept_blocks)
        if not kept_blocks:
            continue
        copied = dict(message)
        copied[_CONTENT_KEY] = kept_blocks
        rewritten.append(copied)
    if not dropped_by_role:
        return messages, dropped_by_role
    return rewritten, dropped_by_role


def is_thinking_signature_rejection(detail: str | None) -> bool:
    """Whether an Anthropic 400 body complains about replayed thinking signatures."""
    if not detail:
        return False
    lowered = detail.lower()
    return any(all(marker in lowered for marker in group) for group in _SIGNATURE_REJECTION_MARKERS)


def _rewrite_history(
    messages: list[dict[str, Any]],
    *,
    keep_signed: bool,
) -> tuple[list[dict[str, Any]], ThinkingHistoryReport]:
    dropped_unsigned = 0
    dropped_misplaced = 0
    dropped_messages = 0
    rewritten: list[dict[str, Any]] = []

    for message in messages:
        if not isinstance(message, dict):
            rewritten.append(message)
            continue
        content = message.get(_CONTENT_KEY)
        if not isinstance(content, list) or not any(_is_reasoning_block(b) for b in content):
            rewritten.append(message)
            continue

        is_assistant = str(message.get(_ROLE_KEY) or "") == _ROLE_ASSISTANT
        kept_blocks: list[Any] = []
        for block in content:
            if not _is_reasoning_block(block):
                kept_blocks.append(block)
                continue
            if not is_assistant:
                dropped_misplaced += 1
                continue
            if keep_signed and _is_replayable(block):
                kept_blocks.append(block)
                continue
            dropped_unsigned += 1

        if not kept_blocks:
            dropped_messages += 1
            continue
        copied = deepcopy(message)
        copied[_CONTENT_KEY] = kept_blocks
        rewritten.append(copied)

    return rewritten, ThinkingHistoryReport(
        dropped_unsigned_blocks=dropped_unsigned,
        dropped_misplaced_blocks=dropped_misplaced,
        dropped_empty_messages=dropped_messages,
    )


def _is_reasoning_block(block: Any) -> bool:
    return isinstance(block, dict) and str(block.get(_TYPE_KEY) or "") in _REASONING_BLOCK_TYPES


def _is_replayable(block: dict[str, Any]) -> bool:
    block_type = str(block.get(_TYPE_KEY) or "")
    if block_type == BLOCK_TYPE_REDACTED_THINKING:
        data = block.get(_DATA_KEY)
        return isinstance(data, str) and bool(data.strip())
    signature = block.get(_SIGNATURE_KEY)
    return isinstance(signature, str) and bool(signature.strip())


__all__ = [
    "ThinkingHistoryReport",
    "drop_non_assistant_thinking",
    "is_thinking_signature_rejection",
    "sanitize_thinking_history",
    "strip_thinking_history",
]
