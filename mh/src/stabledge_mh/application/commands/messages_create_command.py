from dataclasses import dataclass, field
from typing import Any

from stabledge_mh.domain.models.mcp import McpRequestOptions
from stabledge_mh.domain.models.request_principal import RequestPrincipal


@dataclass(slots=True)
class MessagesCreateCommand:
    """
    Application-layer command for ``/v1/messages`` and unified routes.

    :ivar trace_id: distributed trace identifier.
    :ivar request_id: per-request identifier.
    :ivar model: client model id resolved via the registry.
    :ivar messages: Claude API message objects (role + content blocks).
    :ivar system: optional string or structured system prompt.
    :ivar tools: optional tool definitions.
    :ivar tool_choice: optional tool selection policy.
    :ivar thinking: optional extended thinking configuration.
    :ivar reasoning_effort: optional five-tier thinking effort hint.
    :ivar stream: whether the HTTP layer should stream SSE.
    :ivar temperature: optional sampling temperature.
    :ivar top_p: optional nucleus sampling parameter.
    :ivar max_tokens: optional response length cap.
    :ivar stop_sequences: optional stop sequence list.
    :ivar metadata: opaque vendor metadata bag.
    :ivar company_uuid: canonical caller company UUID parsed from the
        ``X-Company-UUID`` header (migration 038). ``None`` when the
        caller is anonymous; required for dedicated (API-pool-bound)
        models, where the application service enforces the company's
        ``company_api_pool_assignment`` before any upstream call.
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
    company_uuid: str | None = None
    principal: RequestPrincipal = field(default_factory=RequestPrincipal.anonymous)
    mcp: McpRequestOptions | None = None
