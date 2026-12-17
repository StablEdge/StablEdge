"""Microcompaction — dehydrate oversized historical tool results before summary.

Runs *before* the main LLM-based compaction (and on the conservative
failure path) so a single huge tool output — e.g. a broad
``grep(".", path=".", mode="files")`` — cannot blow up the summary request or
push the real conversation context out of the model window.

Dehydration keeps a head/tail preview plus the ``tool_call_id`` and original
length so the model can decide to re-run the tool if full output is needed,
instead of silently losing the entire result.
"""

from __future__ import annotations

import logging

from app.agent.context.config import (
    MICROCOMPACT_RECENT_PROTECTED_MESSAGES,
    MICROCOMPACT_TOOL_RESULT_MAX_CHARS,
    MICROCOMPACT_TOOL_RESULT_PREVIEW_CHARS,
)
from app.agent.skill_identity import verbatim_result_indices
from app.primitives.messages import BaseMessage, ToolMessage

logger = logging.getLogger(__name__)


def _content_str(msg: BaseMessage) -> str:
    return msg.content if isinstance(msg.content, str) else str(msg.content)


def _dehydrate_tool_content(content: str, tool_call_id: str) -> str:
    """Replace an oversized tool result with a bounded, self-describing preview."""
    preview = MICROCOMPACT_TOOL_RESULT_PREVIEW_CHARS
    head = content[:preview]
    tail = content[-preview:]
    removed = len(content) - len(head) - len(tail)
    call_ref = tool_call_id or "unknown"
    return (
        f"[tool_result dehydrated for compaction | tool_call_id={call_ref} "
        f"| original_chars={len(content):,} | removed_chars={removed:,}]\n"
        "--- head preview ---\n"
        f"{head}\n"
        "--- tail preview ---\n"
        f"{tail}\n"
        "[end dehydrated tool_result; re-run the original tool if the full "
        "output is required]"
    )


def largest_tool_result(messages: list[BaseMessage]) -> tuple[str, int]:
    """Return ``(tool_call_id, char_len)`` of the biggest ``ToolMessage``.

    Used for diagnostics when compaction fails so logs point at the source of
    the oversized payload.  Returns ``("", 0)`` when there are no tool results.
    """
    worst_id = ""
    worst_len = 0
    for msg in messages:
        if not isinstance(msg, ToolMessage):
            continue
        length = len(_content_str(msg))
        if length > worst_len:
            worst_len = length
            worst_id = msg.tool_call_id or ""
    return worst_id, worst_len


def microcompact_history(
    messages: list[BaseMessage],
) -> tuple[list[BaseMessage], int]:
    """Return ``(new_messages, dehydrated_count)`` with oversized tool results dehydrated.

    The most recent ``MICROCOMPACT_RECENT_PROTECTED_MESSAGES`` messages are left
    untouched so the immediate working context survives intact; only older
    ``ToolMessage`` payloads above the inline budget are dehydrated.
    Verbatim Skill results are never dehydrated: DAB validates them byte for byte (Q279).
    """
    if not messages:
        return messages, 0

    protect_from = max(0, len(messages) - MICROCOMPACT_RECENT_PROTECTED_MESSAGES)
    passthrough = verbatim_result_indices(messages)
    out: list[BaseMessage] = []
    dehydrated = 0

    for idx, msg in enumerate(messages):
        if idx >= protect_from or not isinstance(msg, ToolMessage) or idx in passthrough:
            out.append(msg)
            continue

        content = _content_str(msg)
        if len(content) <= MICROCOMPACT_TOOL_RESULT_MAX_CHARS:
            out.append(msg)
            continue

        new_content = _dehydrate_tool_content(content, msg.tool_call_id)
        out.append(ToolMessage(content=new_content, tool_call_id=msg.tool_call_id))
        dehydrated += 1
        logger.info(
            "Microcompact dehydrated tool result idx=%d tool_call_id=%s %d -> %d chars",
            idx,
            msg.tool_call_id,
            len(content),
            len(new_content),
        )

    if dehydrated:
        logger.info(
            "Microcompaction dehydrated %d/%d historical tool results",
            dehydrated,
            len(messages),
        )
    return out, dehydrated
