from dataclasses import dataclass, field
from typing import Any

from stabledge_mh.domain.models.mcp import McpRequestOptions
from stabledge_mh.domain.models.request_principal import RequestPrincipal


@dataclass(slots=True)
class ResponsesCreateCommand:
    """
    Application-layer command for ``/v1/responses``.

    :ivar trace_id: distributed trace identifier.
    :ivar request_id: per-request identifier.
    :ivar model: client model id resolved via the registry.
    :ivar input: string or structured items for the Responses API ``input`` field.
    :ivar instructions: optional system-style instructions.
    :ivar previous_response_id: optional multi-turn continuation id.
    :ivar reasoning: optional reasoning configuration object.
    :ivar tools: optional tool definitions for function calling.
    :ivar tool_choice: optional tool selection policy.
    :ivar stream: whether the HTTP layer should return SSE.
    :ivar temperature: optional sampling temperature.
    :ivar max_output_tokens: optional cap on generated tokens.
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
    company_uuid: str | None = None
    principal: RequestPrincipal = field(default_factory=RequestPrincipal.anonymous)
    mcp: McpRequestOptions | None = None
