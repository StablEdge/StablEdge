from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import StreamingResponse

from stabledge_mh.api.dependencies import (
    get_messages_application_service,
    get_request_principal,
)
from stabledge_mh.api.dependencies.text_idempotency import get_text_inference_idempotency_service
from stabledge_mh.api.dependencies.text_idempotency_key import get_optional_text_idempotency_key
from stabledge_mh.api.schemas.request.messages import UnifiedMessagesRequest
from stabledge_mh.api.schemas.response import ClaudeMessagesResponse, ClaudeUsageResponse
from stabledge_mh.api.schemas.response.messages import cache_creation_split_from_usage
from stabledge_mh.api.v1._text_inference_idempotency import (
    claim_text_inference,
    complete_sync_idempotency,
    fail_idempotency,
    replay_response,
    set_idempotency_headers,
    stream_headers,
    wrap_idempotent_stream,
)
from stabledge_mh.application.commands.messages_create_command import MessagesCreateCommand
from stabledge_mh.application.services.messages_application_service import (
    MessagesApplicationService,
)
from stabledge_mh.application.services.text_inference_idempotency_application_service import (
    TextInferenceIdempotencyService,
)
from stabledge_mh.domain.models.mcp import McpRequestOptions
from stabledge_mh.domain.models.request_principal import RequestPrincipal
from stabledge_mh.infra.logging.hop_timing import start_hop_timer
from stabledge_mh.infra.logging.trace import new_request_id, new_trace_id

router = APIRouter(tags=["unified-messages"])


@router.post("/messages", response_model=ClaudeMessagesResponse)
async def create_unified_messages(
    http_request: Request,
    request: UnifiedMessagesRequest,
    response: Response,
    principal: RequestPrincipal = Depends(get_request_principal),
    app_service: MessagesApplicationService = Depends(get_messages_application_service),
    idempotency_key: str | None = Depends(get_optional_text_idempotency_key),
    idempotency_service: TextInferenceIdempotencyService = Depends(
        get_text_inference_idempotency_service
    ),
) -> ClaudeMessagesResponse | StreamingResponse:
    """
    Create a Messages API completion; model registry selects OpenAI or Anthropic.

    :param http_request: current HTTP request context, used to read request-scoped
        tracing metadata from ``http_request.state``.
    :param request: Claude-shaped messages payload validated by the API schema.
    :param app_service: injected application service for the unified Messages use case.
    :return: a ``ClaudeMessagesResponse`` or an SSE ``StreamingResponse`` when
        ``stream`` is true.
    """
    hop_timer = start_hop_timer(
        getattr(http_request.state, "started_at", None), correlation_id=idempotency_key
    )
    hop_timer.mark("handler")
    trace_id = getattr(http_request.state, "trace_id", None) or new_trace_id()
    request_id = getattr(http_request.state, "request_id", None) or new_request_id()
    idempotency = await claim_text_inference(
        idempotency_key=idempotency_key,
        endpoint="/v1/messages",
        request=request,
        principal=principal,
        trace_id=trace_id,
        request_id=request_id,
        service=idempotency_service,
    )
    hop_timer.mark("idempotency_claimed")
    if idempotency is not None:
        replayed = replay_response(idempotency, response)
        if replayed is not None:
            return replayed

    command = MessagesCreateCommand(
        trace_id=trace_id,
        request_id=request_id,
        model=request.model,
        system=_normalize_system(request.system),
        messages=[item.model_dump(exclude_none=True) for item in request.messages],
        tools=request.tools,
        tool_choice=request.tool_choice,
        thinking=request.thinking,
        reasoning_effort=request.reasoning_effort,
        stream=request.stream,
        temperature=request.temperature,
        top_p=request.top_p,
        max_tokens=request.max_tokens,
        stop_sequences=request.stop_sequences,
        metadata=request.metadata,
        cache_control=request.cache_control.model_dump(exclude_none=True)
        if request.cache_control is not None
        else None,
        prompt_cache_key=request.prompt_cache_key,
        principal=principal,
        mcp=(
            McpRequestOptions(
                server_ids=tuple(request.mcp.servers), max_rounds=request.mcp.max_rounds
            )
            if request.mcp is not None
            else None
        ),
    )

    if request.stream is True:
        try:
            stream = await app_service.create_stream(command)
        except BaseException as exc:
            await fail_idempotency(
                decision=idempotency,
                exc=exc,
                service=idempotency_service,
            )
            raise
        if idempotency is not None:
            stream = wrap_idempotent_stream(
                stream,
                decision=idempotency,
                service=idempotency_service,
            )
            headers = stream_headers(idempotency)
        else:
            headers = {
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            }
        return StreamingResponse(
            stream,
            media_type="text/event-stream",
            headers=headers,
        )

    try:
        result = await app_service.create(command)
    except BaseException as exc:
        await fail_idempotency(
            decision=idempotency,
            exc=exc,
            service=idempotency_service,
        )
        raise
    api_response = ClaudeMessagesResponse(
        id=result.message_id,
        type=result.type,
        role=result.role,
        model=result.model,
        content=result.content,
        stop_reason=result.stop_reason,
        stop_sequence=result.stop_sequence,
        usage=ClaudeUsageResponse(
            input_tokens=int(result.usage.get("input_tokens", 0)),
            output_tokens=int(result.usage.get("output_tokens", 0)),
            total_tokens=int(result.usage.get("total_tokens", 0)),
            reasoning_tokens=int(result.usage.get("reasoning_tokens", 0)),
            cache_creation_input_tokens=int(result.usage.get("cache_creation_input_tokens", 0)),
            cache_read_input_tokens=int(result.usage.get("cache_read_input_tokens", 0)),
            cache_creation=cache_creation_split_from_usage(result.usage),
        ),
        pricing=result.pricing,
        trace_id=trace_id,
        request_id=request_id,
        provider=result.provider,
        raw_response=result.raw_response,
        metadata=result.metadata if result.metadata else None,
    )
    await complete_sync_idempotency(
        decision=idempotency,
        response=api_response,
        service=idempotency_service,
    )
    if idempotency is not None:
        set_idempotency_headers(response, idempotency, status="created")
    return api_response


def _normalize_system(value):
    """
    Normalize ``system`` to either a string, ``None``, or a list of content blocks.

    :param value: API ``system`` field (string, omitted, or structured blocks).
    :return: a string, ``None``, or a list of dicts for the application command.
    """
    if isinstance(value, str) or value is None:
        return value
    return [item.model_dump(exclude_none=True) for item in value]
