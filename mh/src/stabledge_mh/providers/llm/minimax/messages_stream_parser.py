from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import RetryableProviderException
from stabledge_mh.domain.models.messages_stream_result import MessagesStreamResult
from stabledge_mh.domain.models.relay_context import RelayContext

from .client_factory import MiniMaxStreamingContext
from .messages_response_assembler import merge_messages_usage


async def parse_messages_stream(
    stream: MiniMaxStreamingContext,
    relay_context: RelayContext,
) -> MessagesStreamResult:
    usage: dict[str, int] = {
        "input_tokens": 0,
        "output_tokens": 0,
        "total_tokens": 0,
    }
    metadata: dict[str, Any] = {"status": "in_progress"}

    async def _events() -> AsyncIterator[str]:
        event_name: str | None = None
        data_lines: list[str] = []

        async def _flush() -> str | None:
            nonlocal event_name, data_lines
            if not data_lines:
                event_name = None
                return None
            data_text = "\n".join(data_lines)
            name = event_name
            event_name = None
            data_lines = []
            try:
                payload = json.loads(data_text)
            except json.JSONDecodeError:
                return None
            if not isinstance(payload, dict):
                return None
            _capture_event(payload, usage, metadata)
            del name
            return json.dumps(payload, ensure_ascii=False)

        async for line in stream.aiter_lines():
            if line == "":
                chunk = await _flush()
                if chunk is not None:
                    yield chunk
                continue
            if line.startswith("event:"):
                event_name = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:].lstrip())

        chunk = await _flush()
        if chunk is not None:
            yield chunk
        if metadata["status"] == "in_progress":
            metadata["status"] = "completed"

    return MessagesStreamResult(
        events=_events(),
        provider="minimax",
        model=relay_context.provider_model,
        usage=usage,
        metadata=metadata,
    )


def _capture_event(
    event: dict[str, Any], usage: dict[str, int], metadata: dict[str, Any]
) -> None:
    event_type = event.get("type")
    if event_type == "message_start":
        message = event.get("message")
        if isinstance(message, dict):
            merge_messages_usage(usage, message.get("usage"))
            if isinstance(message.get("id"), str):
                metadata["message_id"] = message["id"]
    elif event_type == "message_delta":
        merge_messages_usage(usage, event.get("usage"))
        delta = event.get("delta")
        if isinstance(delta, dict) and isinstance(delta.get("stop_reason"), str):
            metadata["stop_reason"] = delta["stop_reason"]
    elif event_type == "message_stop":
        metadata["status"] = "completed"
    elif event_type == "error":
        metadata["status"] = "failed"
        error = event.get("error")
        message = error.get("message") if isinstance(error, dict) else None
        raise RetryableProviderException(
            message=str(message or "MiniMax Messages stream returned an error"),
            code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
        )
