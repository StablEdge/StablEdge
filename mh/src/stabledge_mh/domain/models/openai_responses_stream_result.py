from dataclasses import dataclass, field
from typing import Any, AsyncIterator


@dataclass(slots=True)
class OpenAIResponsesStreamResult:
    """Streaming OpenAI Responses events + usage (``/v1/responses`` with ``stream``)."""

    events: AsyncIterator[str]
    provider: str
    model: str
    usage: dict[str, int]
    metadata: dict[str, Any] = field(default_factory=dict)
