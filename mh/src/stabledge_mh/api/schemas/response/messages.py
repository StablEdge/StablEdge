from collections.abc import Mapping
from typing import Any

from pydantic import BaseModel, Field, SerializerFunctionWrapHandler, model_serializer

from stabledge_mh.services.cache_usage import (
    USAGE_KEY_CACHE_CREATION_1H,
    cache_creation_1h_from_payload,
    cache_creation_split_object,
)


class CacheCreationSplitResponse(BaseModel):
    """Cache-write total split by duration; the two parts add up to the total."""

    ephemeral_5m_input_tokens: int = 0
    ephemeral_1h_input_tokens: int = 0


class ClaudeUsageResponse(BaseModel):
    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    reasoning_tokens: int = 0
    cache_creation_input_tokens: int = 0
    cache_read_input_tokens: int = 0
    # Present only when the upstream split the cache write by duration.
    cache_creation: CacheCreationSplitResponse | None = None

    @model_serializer(mode="wrap")
    def _omit_absent_split(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        data = handler(self)
        if isinstance(data, dict) and data.get("cache_creation") is None:
            data.pop("cache_creation", None)
        return data


def cache_creation_split_from_usage(
    usage: Mapping[str, Any],
) -> CacheCreationSplitResponse | None:
    """Wire split for a normalised usage dict, or ``None`` when there is no 1h key."""

    if USAGE_KEY_CACHE_CREATION_1H not in usage:
        return None
    one_hour = cache_creation_1h_from_payload(usage) or 0
    return CacheCreationSplitResponse(
        **cache_creation_split_object(usage.get("cache_creation_input_tokens", 0), one_hour)
    )


class ClaudeMessagesResponse(BaseModel):
    id: str | None
    type: str = "message"
    role: str = "assistant"
    model: str
    content: list[dict[str, Any]] = Field(default_factory=list)
    stop_reason: str | None = None
    stop_sequence: str | None = None
    usage: ClaudeUsageResponse
    pricing: dict[str, Any] | None = None
    trace_id: str
    request_id: str
    provider: str | None = None
    raw_response: dict[str, Any] | None = None
    metadata: dict[str, Any] | None = None
