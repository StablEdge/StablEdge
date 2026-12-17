from __future__ import annotations

import logging
from dataclasses import replace
from typing import Any

import httpx

from stabledge_mh.application.converters.thinking_history import log_unexpected_thinking_drops
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.models.messages_request import MessagesRequest
from stabledge_mh.domain.models.messages_result import MessagesResult
from stabledge_mh.domain.models.messages_stream_result import MessagesStreamResult
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.providers.base import BaseMessagesAdapter
from stabledge_mh.providers.llm.anthropic.thinking_history import drop_non_assistant_thinking
from stabledge_mh.providers.llm.max_tokens_policy import fit_thinking_budget, required_max_tokens
from stabledge_mh.providers.llm.thinking_gating import apply_thinking_effort
from stabledge_mh.providers.llm.upstream_error_text import (
    UpstreamErrorLogContext,
    response_content_type,
)

from .client_factory import MiniMaxClientFactory, resolve_messages_post_url
from .constants import (
    ACCEPT_JSON,
    AUTHORIZATION_BEARER_PREFIX,
    CONTENT_TYPE_JSON,
    HEADER_ACCEPT,
    HEADER_AUTHORIZATION,
    HEADER_CONTENT_TYPE,
)
from .error_mapping import classify_http_error, parse_error_body
from .messages_capabilities import (
    normalize_messages_request,
    validate_messages_request,
)
from .messages_response_assembler import assemble_messages_result
from .messages_stream_parser import parse_messages_stream

logger = logging.getLogger(__name__)

_THINKING_KEY = "thinking"
_THINKING_TYPE_KEY = "type"
_THINKING_TYPE_DISABLED = "disabled"
_OUTPUT_CONFIG_KEY = "output_config"
_OUTPUT_CONFIG_EFFORT_KEY = "effort"


class MiniMaxMessagesAdapter(BaseMessagesAdapter):
    """Native MiniMax Anthropic-compatible ``/anthropic/v1/messages`` adapter."""

    def __init__(self, client_factory: MiniMaxClientFactory) -> None:
        self._client_factory = client_factory

    async def generate_messages(
        self,
        request: MessagesRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> MessagesResult:
        request = _prepare_request(request, relay_context)
        try:
            response = await self._client_factory.post_messages(
                url=resolve_messages_post_url(credential.base_url),
                json_body=_build_body(request, relay_context, stream=False),
                headers=_headers(credential),
                timeout_seconds=relay_context.timeout_seconds,
            )
        except httpx.HTTPError as exc:
            raise RetryableProviderException(
                message=f"MiniMax Messages transport error: {exc}",
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            ) from exc

        if response.status_code >= 400:
            raise _http_error(
                response.status_code,
                response.body_text,
                content_type=response_content_type(response.headers),
                relay_context=relay_context,
            )
        raw = response.json_body
        if not isinstance(raw, dict):
            raise RetryableProviderException(
                message="MiniMax Messages returned a non-object response",
                code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
            )
        return assemble_messages_result(raw, relay_context)

    async def generate_messages_stream(
        self,
        request: MessagesRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> MessagesStreamResult:
        request = _prepare_request(request, relay_context)
        stream_context = self._client_factory.stream_messages(
            url=resolve_messages_post_url(credential.base_url),
            json_body=_build_body(request, relay_context, stream=True),
            headers=_headers(credential),
            timeout_seconds=relay_context.timeout_seconds,
        )
        try:
            stream = await stream_context.__aenter__()
        except httpx.HTTPError as exc:
            raise RetryableProviderException(
                message=f"MiniMax Messages stream transport error: {exc}",
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            ) from exc

        if stream.status_code >= 400:
            try:
                body = (await stream.aread_body()).decode("utf-8", errors="replace")
            finally:
                await stream_context.__aexit__(None, None, None)
            raise _http_error(
                stream.status_code,
                body,
                content_type=response_content_type(stream.response_headers),
                relay_context=relay_context,
            )

        parsed = await parse_messages_stream(stream, relay_context)
        original_events = parsed.events

        async def _events():
            try:
                async for chunk in original_events:
                    yield chunk
            finally:
                await stream_context.__aexit__(None, None, None)

        parsed.events = _events()
        return parsed


def _prepare_request(request: MessagesRequest, relay_context: RelayContext) -> MessagesRequest:
    """Apply protocol and endpoint wire rewrites, then validate against model data."""
    # Protocol rule (provider-neutral): reasoning blocks are only valid in assistant
    # turns; misplaced ones would only get the whole call rejected upstream (400).
    messages, misplaced_by_role = drop_non_assistant_thinking(request.messages)
    if misplaced_by_role:
        log_unexpected_thinking_drops(
            misplaced_by_role,
            target="anthropic_messages",
            model=request.model,
            trace_id=request.trace_id,
            request_id=request.request_id,
        )
        request = replace(request, messages=messages)
    normalized = normalize_messages_request(request, relay_context)
    if normalized.thinking != request.thinking:
        logger.info(
            "[THINKING-TRACE] minimax messages thinking rewritten model=%s "
            "from=%s to=%s trace_id=%s request_id=%s",
            relay_context.provider_model,
            request.thinking,
            normalized.thinking,
            relay_context.trace_id,
            relay_context.request_id,
        )
    if normalized.tool_choice != request.tool_choice:
        logger.warning(
            "[TOOL-CHOICE] minimax messages tool_choice downgraded model=%s "
            "from=%s to=%s reason=endpoint accepts auto/none only "
            "trace_id=%s request_id=%s",
            relay_context.provider_model,
            request.tool_choice,
            normalized.tool_choice,
            relay_context.trace_id,
            relay_context.request_id,
        )
    validate_messages_request(normalized, relay_context)
    return normalized


def _build_body(
    request: MessagesRequest, relay_context: RelayContext, *, stream: bool
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "model": relay_context.provider_model,
        "messages": request.messages,
        "stream": stream,
    }
    for key in (
        "system",
        "tools",
        "tool_choice",
        "thinking",
        "temperature",
        "top_p",
        "stop_sequences",
        "metadata",
    ):
        value = getattr(request, key)
        if value is not None:
            if key == "tool_choice" and isinstance(value, str):
                value = {"type": value}
            body[key] = value
    # Required by the messages protocol; thinking counts against it (P-036b, P-040).
    max_tokens = required_max_tokens(
        request.max_tokens, relay_context.context_window_tokens, relay_context.input_tokens_estimate
    )
    body["max_tokens"] = max_tokens
    if _THINKING_KEY in body:
        body[_THINKING_KEY] = fit_thinking_budget(body[_THINKING_KEY], max_tokens)
    effort = _declared_effort(request, relay_context)
    if effort is not None:
        body[_OUTPUT_CONFIG_KEY] = {_OUTPUT_CONFIG_EFFORT_KEY: effort}
    return body


def _declared_effort(request: MessagesRequest, relay_context: RelayContext) -> str | None:
    """``output_config.effort`` the model data declares for this request.

    Only a menu option (``thinking_efforts``) whose wire carries a string level
    counts: the caller's choice, else the menu default. Without a declared level
    nothing is sent and the upstream applies its own default. Sent only while
    thinking runs (the model data says it always does, or the request turns it on).
    """
    if not (relay_context.thinking_forced or _thinking_requested(request.thinking)):
        return None
    applied = apply_thinking_effort(
        request.thinking,
        request.reasoning_effort,
        relay_context.thinking_efforts,
        relay_context.provider,
    )
    if applied.option is None:
        return None
    return applied.reasoning_effort


def _thinking_requested(thinking: Any) -> bool:
    if not isinstance(thinking, dict):
        return False
    kind = thinking.get(_THINKING_TYPE_KEY)
    return isinstance(kind, str) and bool(kind.strip()) and kind.lower() != _THINKING_TYPE_DISABLED


def _headers(credential: ProviderCredential) -> dict[str, str]:
    return {
        HEADER_AUTHORIZATION: f"{AUTHORIZATION_BEARER_PREFIX}{credential.api_key}",
        HEADER_CONTENT_TYPE: CONTENT_TYPE_JSON,
        HEADER_ACCEPT: ACCEPT_JSON,
    }


def _http_error(
    status_code: int,
    body_text: str,
    *,
    content_type: str | None = None,
    relay_context: RelayContext | None = None,
) -> Exception:
    body_bytes = body_text.encode("utf-8", errors="replace")
    # HTML 错误页（含 JSON 内嵌）在 ``parse_error_body`` 内收敛为短文案，原文只写日志。
    parsed = parse_error_body(
        body_bytes,
        status_code=status_code,
        content_type=content_type,
        log_context=UpstreamErrorLogContext.from_relay_context(relay_context),
    )
    classification = classify_http_error(status_code, parsed if isinstance(parsed, dict) else None)
    error = parsed.get("error") if isinstance(parsed, dict) else None
    message = error.get("message") if isinstance(error, dict) else None
    kwargs = {
        "message": str(message or f"MiniMax Messages HTTP {status_code}"),
        "code": classification.code,
        "status_code": status_code,
        "upstream_error": parsed if isinstance(parsed, dict) else None,
    }
    if classification.retryable:
        return RetryableProviderException(**kwargs)
    return NonRetryableProviderException(**kwargs)
