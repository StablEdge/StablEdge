from typing import Literal

from pydantic import BaseModel, Field

from stabledge_mh.api.schemas.request.pricing_context import PricingContextRequestBase


class MessageInput(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: str = Field(min_length=1)


class McpRequestInput(BaseModel):
    servers: list[Literal["local-test"]] = Field(min_length=1, max_length=1)
    max_rounds: int = Field(default=3, ge=1, le=3)


class ChatCompletionRequest(PricingContextRequestBase):
    model_id: str = Field(min_length=1)
    messages: list[MessageInput] = Field(min_length=1)
    temperature: float | None = Field(default=None, ge=0.0, le=2.0)
    max_tokens: int | None = Field(default=None, gt=0)
    mcp: McpRequestInput | None = None
