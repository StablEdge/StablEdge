from dataclasses import dataclass, field
from typing import Any, AsyncIterator


@dataclass(slots=True)
class MessagesStreamResult:
    """SSE event stream and usage for messages endpoints (Claude-style chunks)."""

    events: AsyncIterator[str]
    provider: str
    model: str
    usage: dict[str, int]
    metadata: dict[str, Any] = field(default_factory=dict)
