from dataclasses import dataclass, field
from typing import Any

from stabledge_mh.domain.models.message import Message


@dataclass(slots=True)
class ChatCompletionsRequest:
    """``/v1/chat/completions`` request payload (router uses one shape for providers)."""

    trace_id: str
    request_id: str
    model_id: str
    messages: list[Message]
    temperature: float
    # ``None``: neither the caller nor the model set it; adapters omit the field (P-036b).
    max_tokens: int | None
    tools: list[dict[str, Any]] = field(default_factory=list)
