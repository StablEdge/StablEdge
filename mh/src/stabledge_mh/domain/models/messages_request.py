from dataclasses import dataclass
from typing import Any


@dataclass(slots=True)
class MessagesRequest:
    """
    Anthropic / Claude Messages API-shaped request (``/v1/anthropic/messages`` and
    ``/v1/messages``).
    For OpenAI models on the multi-provider path, this is converted to
    :class:`OpenAIResponsesRequest` in ``anthropic_to_openai_request``.
    """

    trace_id: str
    request_id: str
    model: str
    messages: list[dict[str, Any]]
    system: str | list[dict[str, Any]] | None = None
    tools: list[dict[str, Any]] | None = None
    tool_choice: str | dict[str, Any] | None = None
    thinking: dict[str, Any] | None = None
    reasoning_effort: str | None = None
    stream: bool | None = None
    temperature: float | None = None
    top_p: float | None = None
    max_tokens: int | None = None
    stop_sequences: list[str] | None = None
    metadata: dict[str, Any] | None = None
    cache_control: dict[str, Any] | None = None
    prompt_cache_key: str | None = None
