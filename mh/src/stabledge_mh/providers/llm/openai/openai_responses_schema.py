# Define OpenAI Responses API schemas and typed generation results.
from dataclasses import dataclass, field
from typing import Any, Literal

from pydantic import BaseModel, Field


class OpenAIResponsesRequestTextItem(BaseModel):
    """Minimal typed OpenAI Responses input text fragment (reference schema)."""

    type: Literal["input_text"] = "input_text"
    text: str


class OpenAIResponsesRequestMessageItem(BaseModel):
    """Reference schema: one Responses message with list of text items only."""

    role: Literal["user", "assistant", "system", "developer"]
    content: list[OpenAIResponsesRequestTextItem]


class OpenAIResponsesRequest(BaseModel):
    """Narrow reference model for OpenAI Responses create payloads (documentation/tests)."""

    model: str
    input: list[OpenAIResponsesRequestMessageItem]
    temperature: float
    max_output_tokens: int


class OpenAIResponsesUsage(BaseModel):
    """Token accounting fragment mirrored from OpenAI Responses JSON."""

    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int | None = None


class OpenAIResponsesOutputTextItem(BaseModel):
    """Single output text fragment inside a Responses ``output`` item."""

    type: str
    text: str | None = None


class OpenAIResponsesOutputItem(BaseModel):
    """Container for nested output content blocks in reference parsing."""

    content: list[OpenAIResponsesOutputTextItem] = Field(default_factory=list)


class OpenAIResponses(BaseModel):
    """High-level reference shape for a Responses API JSON body (subset of fields)."""

    id: str | None = None
    status: str | None = None
    output_text: str | None = None
    usage: OpenAIResponsesUsage = Field(default_factory=OpenAIResponsesUsage)
    output: list[OpenAIResponsesOutputItem] = Field(default_factory=list)


@dataclass(slots=True)
class OpenAIChatCompletionResult:
    """
    Normalized non-streaming chat completion returned by :class:`OpenAIProviderClient`.

    :ivar output_text: assistant-visible text.
    :ivar finish_reason: vendor finish reason string.
    :ivar input_tokens: prompt tokens reported by the vendor.
    :ivar output_tokens: completion tokens reported by the vendor.
    :ivar total_tokens: aggregate tokens when provided.
    :ivar raw_response: full JSON body for debugging/auditing.
    """

    output_text: str
    finish_reason: str
    input_tokens: int
    output_tokens: int
    total_tokens: int
    raw_response: dict[str, Any]
    tool_calls: list[dict[str, Any]] = field(default_factory=list)


@dataclass(slots=True)
class OpenAIResponsesResult:
    """
    Normalized non-streaming Responses result from :class:`OpenAIProviderClient`.

    :ivar response_id: OpenAI response id when present.
    :ivar status: completion status string from the vendor.
    :ivar output_text: flattened assistant text when available.
    :ivar input_tokens: prompt-side token count.
    :ivar output_tokens: generated token count.
    :ivar total_tokens: total tokens when reported.
    :ivar reasoning_tokens: reasoning budget usage when reported.
    :ivar output_items: raw ``output`` array entries as dicts.
    :ivar tool_calls: extracted function calls for adapters.
    :ivar raw_response: full JSON body for debugging.
    """

    response_id: str | None
    status: str
    output_text: str
    input_tokens: int
    output_tokens: int
    total_tokens: int
    reasoning_tokens: int
    output_items: list[dict[str, Any]]
    tool_calls: list[dict[str, Any]]
    raw_response: dict[str, Any]
    cache_read_input_tokens: int = 0
    cache_creation_input_tokens: int = 0
