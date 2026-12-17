from dataclasses import dataclass, field
from typing import Any


@dataclass(slots=True)
class MessagesResult:
    """Assistant message in Claude Messages response shape (messages endpoints)."""

    message_id: str | None
    type: str
    role: str
    content: list[dict[str, Any]]
    provider: str
    model: str
    usage: dict[str, int]
    stop_reason: str | None = None
    stop_sequence: str | None = None
    pricing: dict[str, Any] | None = None
    raw_response: dict[str, Any] | None = None
    metadata: dict[str, Any] = field(default_factory=dict)
