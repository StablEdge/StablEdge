from dataclasses import dataclass
from typing import Any


@dataclass(slots=True)
class OpenAIResponsesRequest:
    """
    Request payload for OpenAI's **Responses API** (``responses.create``), used by
    :class:`~app.providers.llm.openai.responses_adapter.OpenAIResponsesAdapter` and built from
    ``/v1/responses`` or from the OpenAI branch of the multi-provider Messages route (via
    ``anthropic_messages_to_openai_responses_request`` in ``anthropic_to_openai_request``).

    :ivar thinking_requested: the caller's thinking on / off when the request came
        from the Messages surface (``True`` = on, ``False`` = off, ``None`` = not
        stated). Provider-neutral: a Responses adapter whose upstream has its own
        switch field maps it there; OpenAI ignores it because ``reasoning``
        already carries the on / off.
    """

    trace_id: str
    request_id: str
    model: str
    input: str | list[dict[str, Any]]
    instructions: str | None = None
    previous_response_id: str | None = None
    reasoning: dict[str, Any] | None = None
    tools: list[dict[str, Any]] | None = None
    tool_choice: str | dict[str, Any] | None = None
    stream: bool | None = None
    temperature: float | None = None
    max_output_tokens: int | None = None
    prompt_cache_key: str | None = None
    thinking_requested: bool | None = None
