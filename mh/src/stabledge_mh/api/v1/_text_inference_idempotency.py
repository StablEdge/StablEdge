"""Shared route helpers for ``/v1/messages`` idempotency."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator

from fastapi import Response

from stabledge_mh.api.schemas.request import ClaudeMessagesRequest
from stabledge_mh.api.schemas.response import ClaudeMessagesResponse
from stabledge_mh.application.services.text_inference_idempotency_application_service import (
    TextInferenceIdempotencyDecision,
    TextInferenceIdempotencyService,
)
from stabledge_mh.config.text_inference_idempotency_constants import (
    TEXT_INFERENCE_IDEMPOTENCY_RESPONSE_HEADER,
    TEXT_INFERENCE_ORIGINAL_REQUEST_ID_HEADER,
    TEXT_INFERENCE_PAYLOAD_FINGERPRINT_HEADER,
)
from stabledge_mh.domain.exceptions.base_exception import AppBaseException
from stabledge_mh.domain.models.request_principal import RequestPrincipal


async def claim_text_inference(
    *,
    idempotency_key: str | None,
    endpoint: str,
    request: ClaudeMessagesRequest,
    principal: RequestPrincipal,
    trace_id: str,
    request_id: str,
    service: TextInferenceIdempotencyService,
) -> TextInferenceIdempotencyDecision | None:
    if idempotency_key is None:
        return None
    return await service.claim(
        idempotency_key=idempotency_key,
        endpoint=endpoint,
        payload=request.model_dump(mode="json", exclude_none=True),
        stream=request.stream is True,
        principal=principal,
        trace_id=trace_id,
        request_id=request_id,
    )


def replay_response(
    decision: TextInferenceIdempotencyDecision,
    response: Response,
) -> ClaudeMessagesResponse | None:
    if decision.replay_response is None:
        return None
    set_idempotency_headers(response, decision, status="replayed")
    return ClaudeMessagesResponse.model_validate(decision.replay_response)


def set_idempotency_headers(
    response: Response,
    decision: TextInferenceIdempotencyDecision,
    *,
    status: str,
) -> None:
    response.headers[TEXT_INFERENCE_IDEMPOTENCY_RESPONSE_HEADER] = status
    response.headers[TEXT_INFERENCE_ORIGINAL_REQUEST_ID_HEADER] = (
        decision.record.original_request_id
    )
    response.headers[TEXT_INFERENCE_PAYLOAD_FINGERPRINT_HEADER] = (
        decision.record.payload_fingerprint
    )


async def complete_sync_idempotency(
    *,
    decision: TextInferenceIdempotencyDecision | None,
    response: ClaudeMessagesResponse,
    service: TextInferenceIdempotencyService,
) -> None:
    if decision is None:
        return
    await service.complete_sync(
        decision.record.uuid,
        response_body=response.model_dump(mode="json"),
    )


async def fail_idempotency(
    *,
    decision: TextInferenceIdempotencyDecision | None,
    exc: BaseException,
    service: TextInferenceIdempotencyService,
) -> None:
    if decision is None:
        return
    error_code = exc.code if isinstance(exc, AppBaseException) else type(exc).__name__
    message = str(exc)[:2000] or type(exc).__name__
    await service.fail(
        decision.record.uuid,
        error_code=error_code,
        error_message=message,
    )


async def wrap_idempotent_stream(
    stream: AsyncIterator[str],
    *,
    decision: TextInferenceIdempotencyDecision,
    service: TextInferenceIdempotencyService,
) -> AsyncIterator[str]:
    completed = False
    error_code: str | None = None
    error_message: str | None = None
    # 流内 error 帧（上游 4xx/5xx、超时、断开）以 HTTP 200 + SSE 形式透传，
    # 不会以异常形式到达这里。之前只记录了最终抛出的异常，客户端断开时
    # ``CancelledError`` 会覆盖真实的供应商根因（2026-09-10：26 条 409 原记录
    # 全部只剩 CancelledError）。这里顺带解析 error 帧，把供应商错误保留下来。
    stream_error: tuple[str, str] | None = None
    try:
        async for chunk in stream:
            if stream_error is None:
                stream_error = _extract_stream_error(chunk)
            yield chunk
        completed = stream_error is None
    except BaseException as exc:
        error_code = exc.code if isinstance(exc, AppBaseException) else type(exc).__name__
        error_message = str(exc)[:2000] or type(exc).__name__
        raise
    finally:
        if stream_error is not None:
            frame_code, frame_message = stream_error
            if error_code is None:
                error_code, error_message = frame_code, frame_message
            else:
                # 供应商错误在前、取消 / 异常在后：根因保留为供应商错误，
                # 把后续异常追加到 message 里，便于排查时看到完整链路。
                error_message = (
                    f"{frame_message} | then {error_code}: {error_message or ''}".strip()
                )[:2000]
                error_code = frame_code
        transition = asyncio.create_task(
            service.complete_stream(
                decision.record.uuid,
                interrupted=not completed,
                error_code=error_code,
                error_message=error_message,
            )
        )
        try:
            await asyncio.shield(transition)
        except asyncio.CancelledError:
            # The shielded transition continues so a disconnected client cannot
            # leave the key reusable while provider/usage side effects may exist.
            pass


_SSE_DATA_PREFIX = "data: "
_STREAM_ERROR_MARKER = '"error"'
_STREAM_ERROR_MESSAGE_MAX_CHARS = 1500


def _extract_stream_error(chunk: str) -> tuple[str, str] | None:
    """Return ``(error_type, message)`` if ``chunk`` is an Anthropic-shaped SSE error frame.

    Cheap substring pre-filter first; only frames that contain ``"error"``
    are JSON-decoded. Malformed frames are ignored (never raise from here).
    """
    if not chunk.startswith(_SSE_DATA_PREFIX) or _STREAM_ERROR_MARKER not in chunk:
        return None
    payload_text = chunk[len(_SSE_DATA_PREFIX) :].strip()
    if not payload_text.startswith("{"):
        return None
    try:
        payload = json.loads(payload_text)
    except (json.JSONDecodeError, TypeError, ValueError):
        return None
    if not isinstance(payload, dict) or payload.get("type") != "error":
        return None
    error = payload.get("error")
    if not isinstance(error, dict):
        return None
    error_type = error.get("type")
    message = error.get("message")
    code = error_type if isinstance(error_type, str) and error_type else "stream_error"
    text = message if isinstance(message, str) and message else code
    return f"STREAM_{code.upper()}", text[:_STREAM_ERROR_MESSAGE_MAX_CHARS]


def stream_headers(
    decision: TextInferenceIdempotencyDecision,
) -> dict[str, str]:
    return {
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
        TEXT_INFERENCE_IDEMPOTENCY_RESPONSE_HEADER: "created",
        TEXT_INFERENCE_ORIGINAL_REQUEST_ID_HEADER: decision.record.original_request_id,
        TEXT_INFERENCE_PAYLOAD_FINGERPRINT_HEADER: decision.record.payload_fingerprint,
    }


__all__ = [
    "claim_text_inference",
    "complete_sync_idempotency",
    "fail_idempotency",
    "replay_response",
    "set_idempotency_headers",
    "stream_headers",
    "wrap_idempotent_stream",
]
