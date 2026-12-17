from dataclasses import dataclass, field
from typing import Any


@dataclass(slots=True)
class ChatCompletionsResult:
    """``/v1/chat/completions`` result payload (normalized across providers)."""

    output_text: str
    provider: str
    model: str
    finish_reason: str
    usage: dict[str, int]
    raw_response: dict[str, Any] | None = None
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
