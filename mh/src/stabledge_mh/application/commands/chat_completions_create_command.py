from dataclasses import dataclass, field

from stabledge_mh.domain.models.mcp import McpRequestOptions
from stabledge_mh.domain.models.request_principal import RequestPrincipal


@dataclass(slots=True)
class ChatCompletionsInputMessage:
    """
    Single chat message tuple used when building chat completion commands.

    :ivar role: OpenAI role string (e.g. ``user``, ``assistant``).
    :ivar content: plain text body for this turn.
    """

    role: str
    content: str


@dataclass(slots=True)
class ChatCompletionsCreateCommand:
    """
    Application-layer command for ``/v1/chat/completions``.

    :ivar trace_id: distributed trace identifier.
    :ivar request_id: per-request identifier.
    :ivar model_id: client model id resolved via the registry.
    :ivar messages: ordered dialogue turns.
    :ivar temperature: optional sampling temperature override.
    :ivar max_tokens: optional max tokens override.
    """

    trace_id: str
    request_id: str
    model_id: str
    messages: list[ChatCompletionsInputMessage]
    temperature: float | None = None
    max_tokens: int | None = None
    company_uuid: str | None = None
    principal: RequestPrincipal = field(default_factory=RequestPrincipal.anonymous)
    mcp: McpRequestOptions | None = None
