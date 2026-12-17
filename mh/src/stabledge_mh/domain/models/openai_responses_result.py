from dataclasses import dataclass
from typing import Any


@dataclass(slots=True)
class OpenAIResponsesResult:
    """Normalized result from OpenAI Responses API (``/v1/responses`` and adapter)."""

    response_id: str | None
    output_text: str
    provider: str
    model: str
    status: str
    usage: dict[str, int]
    output_items: list[dict[str, Any]]
    tool_calls: list[dict[str, Any]]
    raw_response: dict[str, Any] | None = None
