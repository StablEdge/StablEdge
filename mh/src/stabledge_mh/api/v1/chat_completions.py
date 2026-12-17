from fastapi import APIRouter, Depends, Request

from stabledge_mh.api.dependencies import (
    get_chat_completions_application_service,
    get_request_principal,
)
from stabledge_mh.api.schemas.request import ChatCompletionRequest
from stabledge_mh.api.schemas.response import ChatCompletionResponse, TokenUsage
from stabledge_mh.application.commands.chat_completions_create_command import (
    ChatCompletionsCreateCommand,
    ChatCompletionsInputMessage,
)
from stabledge_mh.application.services.chat_completions_service import (
    ChatCompletionsApplicationService,
)
from stabledge_mh.domain.models.mcp import McpRequestOptions
from stabledge_mh.domain.models.request_principal import RequestPrincipal
from stabledge_mh.infra.logging.trace import new_request_id, new_trace_id
from stabledge_mh.services.length_limit_stop import to_chat_finish_reason

router = APIRouter(tags=["chat"])


@router.post("/chat/completions", response_model=ChatCompletionResponse)
async def create_chat_completion(
    http_request: Request,
    request: ChatCompletionRequest,
    principal: RequestPrincipal = Depends(get_request_principal),
    app_service: ChatCompletionsApplicationService = Depends(
        get_chat_completions_application_service
    ),
) -> ChatCompletionResponse:
    """
    Create a chat completion from the incoming request payload.

    :param http_request: current HTTP request context, used to read request-scoped
        tracing metadata from ``http_request.state``.
    :param request: parsed chat completion payload validated by the API schema.
    :param app_service: injected application service responsible for executing
        the chat-completions use case.
    :return: a normalized ``ChatCompletionResponse`` containing tracing fields,
        generated output text, token usage, provider metadata, and finish reason.
    """
    trace_id = getattr(http_request.state, "trace_id", None) or new_trace_id()
    request_id = getattr(http_request.state, "request_id", None) or new_request_id()

    command = ChatCompletionsCreateCommand(
        trace_id=trace_id,
        request_id=request_id,
        model_id=request.model_id,
        messages=[
            ChatCompletionsInputMessage(role=m.role, content=m.content) for m in request.messages
        ],
        temperature=request.temperature,
        max_tokens=request.max_tokens,
        principal=principal,
        mcp=(
            McpRequestOptions(
                server_ids=tuple(request.mcp.servers), max_rounds=request.mcp.max_rounds
            )
            if request.mcp is not None
            else None
        ),
    )

    result = await app_service.create(command)
    input_tokens = int(result.usage.get("input_tokens", 0))
    output_tokens = int(result.usage.get("output_tokens", 0))
    return ChatCompletionResponse(
        trace_id=trace_id,
        request_id=request_id,
        output_text=result.output_text,
        usage=TokenUsage(
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            total_tokens=int(result.usage.get("total_tokens", input_tokens + output_tokens)),
        ),
        provider=result.provider,
        provider_model=result.model,
        finish_reason=to_chat_finish_reason(result.finish_reason),
    )
