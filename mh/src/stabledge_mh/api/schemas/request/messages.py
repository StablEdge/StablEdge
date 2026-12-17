from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from stabledge_mh.api.schemas.request.content_blocks import (
    CacheControlEphemeral,
    ContentBlock,
    SystemBlock,
)
from stabledge_mh.api.schemas.request.pricing_context import PricingContextRequestBase
from stabledge_mh.api.schemas.request.text import McpRequestInput
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.models.provider_credential import AnthropicApiAuth


class ClaudeMessageInput(BaseModel):
    role: Literal["user", "assistant"]
    content: str | list[ContentBlock]


class ClaudeMessagesRequest(PricingContextRequestBase):
    model_config = ConfigDict(extra="forbid")
    model: str = Field(min_length=1)
    system: str | list[SystemBlock] | None = None
    messages: list[ClaudeMessageInput] = Field(min_length=1)
    tools: list[dict[str, Any]] | None = None
    tool_choice: str | dict[str, Any] | None = None
    thinking: dict[str, Any] | None = None
    reasoning_effort: str | None = None
    stream: bool | None = None
    temperature: float | None = Field(default=None, ge=0.0, le=2.0)
    top_p: float | None = Field(default=None, ge=0.0, le=1.0)
    max_tokens: int | None = Field(default=None, gt=0)
    stop_sequences: list[str] | None = None
    metadata: dict[str, Any] | None = None
    cache_control: CacheControlEphemeral | None = None
    prompt_cache_key: str | None = Field(default=None, min_length=1, max_length=256)


class UnifiedMessagesRequest(ClaudeMessagesRequest):
    """ModelHub's unified Messages contract, including platform MCP options."""

    mcp: McpRequestInput | None = None

    @model_validator(mode="after")
    def validate_mcp_tool_exclusivity(self) -> "UnifiedMessagesRequest":
        if self.mcp is not None and (self.tools is not None or self.tool_choice is not None):
            raise ValueError("mcp cannot be combined with tools or tool_choice")
        return self


class TestMessagesRequest(ClaudeMessagesRequest):
    base_url: str = Field(min_length=1)
    api_key: str = Field(min_length=1)
    provider: ProviderEnum
    provider_model_name: str = Field(min_length=1)
    timeout_seconds: int = Field(default=60, gt=0)
    default_temperature: float = Field(default=1.0, ge=0.0, le=2.0)
    default_max_tokens: int = Field(default=1024, gt=0)
    anthropic_api_auth: AnthropicApiAuth = "x_api_key"
