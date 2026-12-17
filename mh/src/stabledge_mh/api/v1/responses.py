from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse

from stabledge_mh.api.dependencies import (
    get_request_principal,
    get_responses_application_service,
)
from stabledge_mh.api.schemas.request import ResponsesCreateRequest, ResponsesInputItem
from stabledge_mh.api.schemas.response import (
    ResponsesCreateResponse,
    ResponsesIncompleteDetails,
    ResponsesUsage,
)
from stabledge_mh.api.schemas.response.common import CommonResponse
from stabledge_mh.application.commands.responses_create_command import ResponsesCreateCommand
from stabledge_mh.application.services.responses_service import (
    ResponsesApplicationService,
)
from stabledge_mh.domain.models.mcp import McpRequestOptions
from stabledge_mh.domain.models.request_principal import RequestPrincipal
from stabledge_mh.infra.logging.trace import new_request_id, new_trace_id
from stabledge_mh.services.length_limit_stop import (
    RESPONSES_STATUS_INCOMPLETE,
    responses_incomplete_reason,
)

router = APIRouter(tags=["responses"])


@router.post(
    "/responses",
    response_model=ResponsesCreateResponse,
    responses={
        400: {"model": CommonResponse, "description": "Invalid request payload"},
        429: {"model": CommonResponse, "description": "Provider rate limit"},
        502: {"model": CommonResponse, "description": "Upstream provider failure"},
        503: {
            "model": CommonResponse,
            "description": "Provider credential unavailable",
        },
    },
)
async def create_responses(
    http_request: Request,
    request: ResponsesCreateRequest,
    principal: RequestPrincipal = Depends(get_request_principal),
    app_service: ResponsesApplicationService = Depends(get_responses_application_service),
) -> ResponsesCreateResponse | StreamingResponse:
    """
    Create an OpenAI Responses API completion (non-streaming JSON or SSE stream).

    :param http_request: current HTTP request context, used to read request-scoped
        tracing metadata from ``http_request.state``.
    :param request: parsed Responses payload validated by the API schema.
    :param app_service: injected application service that runs the Responses use case.
    :return: a ``ResponsesCreateResponse`` when ``stream`` is false, or a
        ``StreamingResponse`` of ``text/event-stream`` events when ``stream`` is true.
    """
    trace_id = getattr(http_request.state, "trace_id", None) or new_trace_id()
    request_id = getattr(http_request.state, "request_id", None) or new_request_id()

    command = ResponsesCreateCommand(
        trace_id=trace_id,
        request_id=request_id,
        model=request.model,
        input=_normalize_input(request.input),
        instructions=request.instructions,
        previous_response_id=request.previous_response_id,
        reasoning=request.reasoning,
        tools=request.tools,
        tool_choice=request.tool_choice,
        stream=request.stream,
        temperature=request.temperature,
        max_output_tokens=request.max_output_tokens,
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
        stream = await app_service.create_stream(command)
        return StreamingResponse(
            stream,
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    result = await app_service.create(command)
    input_tokens = int(result.usage.get("input_tokens", 0))
    output_tokens = int(result.usage.get("output_tokens", 0))
    reasoning_tokens = int(result.usage.get("reasoning_tokens", 0))
    incomplete_reason = (
        responses_incomplete_reason(result.raw_response)
        if result.status == RESPONSES_STATUS_INCOMPLETE
        else None
    )
    return ResponsesCreateResponse(
        id=result.response_id,
        status=result.status,
        incomplete_details=(
            ResponsesIncompleteDetails(reason=incomplete_reason)
            if incomplete_reason is not None
            else None
        ),
        model=result.model,
        output_text=result.output_text,
        output_items=result.output_items,
        tool_calls=result.tool_calls,
        usage=ResponsesUsage(
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            total_tokens=int(result.usage.get("total_tokens", input_tokens + output_tokens)),
            reasoning_tokens=reasoning_tokens,
        ),
        trace_id=trace_id,
        request_id=request_id,
    )


def _normalize_input(value: str | list[ResponsesInputItem]) -> str | list[dict]:
    """
    Convert validated input items into primitives accepted by the application layer.

    :param value: either a raw string ``input`` or a list of structured input items.
    :return: the same string, or a list of plain dicts built from the schema models.
    """
    if isinstance(value, str):
        return value
    return [item.model_dump() for item in value]
