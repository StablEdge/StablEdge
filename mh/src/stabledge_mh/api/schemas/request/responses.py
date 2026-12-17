from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator

from stabledge_mh.api.schemas.request.pricing_context import PricingContextRequestBase
from stabledge_mh.api.schemas.request.text import McpRequestInput


class ResponsesInputItem(BaseModel):
    role: Literal["system", "user", "assistant", "developer"]
    content: str | list[dict[str, Any]]


class ResponsesCreateRequest(PricingContextRequestBase):
    model: str = Field(min_length=1)
    input: str | list[ResponsesInputItem]
    instructions: str | None = None
    previous_response_id: str | None = None
    reasoning: dict[str, Any] | None = None
    tools: list[dict[str, Any]] | None = None
    tool_choice: str | dict[str, Any] | None = None
    stream: bool | None = None
    temperature: float | None = Field(default=None, ge=0.0, le=2.0)
    max_output_tokens: int | None = Field(default=None, gt=0)
    mcp: McpRequestInput | None = None

    @model_validator(mode="after")
    def _reject_mixed_tool_ownership(self) -> "ResponsesCreateRequest":
        """Keep platform MCP separate from caller-managed Responses tools."""
        if self.mcp is not None and (self.tools is not None or self.tool_choice is not None):
            raise ValueError("mcp cannot be combined with tools or tool_choice")
        return self
