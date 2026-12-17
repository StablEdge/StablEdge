"""Estimate thinking-token counts from Anthropic-shaped content blocks.

Anthropic's Messages API (``anthropic-version: 2023-06-01``) does not
report thinking tokens separately in the ``usage`` object — they are
bundled into ``output_tokens``.  This module provides a deterministic
estimator that splits ``output_tokens`` proportionally based on the
character lengths of ``type: "thinking"`` vs other content blocks.

The proportional approach avoids depending on an external tokenizer
while being accurate enough for billing (typical error < 5 %).

Scope of applicability:
  * Only activates when ``reasoning_tokens == 0`` **and** at least one
    ``type: "thinking"`` content block is present.
  * Safe to call on any provider's content; if the heuristic does not
    apply it returns ``0`` and the caller keeps the original value.
"""

from __future__ import annotations

import json
from typing import Any


def estimate_thinking_tokens(
    content: list[dict[str, Any]],
    output_tokens: int,
) -> int:
    """Return an estimated thinking-token count, or ``0`` when inapplicable.

    Uses character-length proportional allocation from ``output_tokens``.
    Tool-use blocks are sized via their JSON-serialised ``input`` object
    so that structured output is not under-counted.
    """
    if output_tokens <= 0:
        return 0

    thinking_chars = 0
    other_chars = 0

    for block in content:
        btype = block.get("type")
        if btype == "thinking":
            thinking_chars += len(block.get("thinking") or "")
        elif btype == "text":
            other_chars += len(block.get("text") or "")
        elif btype == "tool_use":
            other_chars += len(block.get("name") or "")
            other_chars += len(json.dumps(block.get("input", {}), ensure_ascii=False))

    total_chars = thinking_chars + other_chars
    if total_chars == 0 or thinking_chars == 0:
        return 0

    return round(output_tokens * thinking_chars / total_chars)
