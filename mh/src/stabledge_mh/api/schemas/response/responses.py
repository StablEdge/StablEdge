from typing import Any

from pydantic import BaseModel, Field


class ResponsesUsage(BaseModel):
    input_tokens: int
    output_tokens: int
    total_tokens: int
    reasoning_tokens: int = 0


class ResponsesIncompleteDetails(BaseModel):
    """OpenAI ``incomplete_details``; set only when ``status`` is ``incomplete``."""

    reason: str


class ResponsesCreateResponse(BaseModel):
    id: str | None
    status: str
    incomplete_details: ResponsesIncompleteDetails | None = None
    model: str
    output_text: str
    output_items: list[dict[str, Any]] = Field(default_factory=list)
    tool_calls: list[dict[str, Any]] = Field(default_factory=list)
    usage: ResponsesUsage
    trace_id: str
    request_id: str
