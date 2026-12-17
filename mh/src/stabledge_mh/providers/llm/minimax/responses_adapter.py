"""Native MiniMax implementation of the OpenAI-compatible Responses surface."""

from __future__ import annotations

import json
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.models.openai_responses_request import OpenAIResponsesRequest
from stabledge_mh.domain.models.openai_responses_result import OpenAIResponsesResult
from stabledge_mh.domain.models.openai_responses_stream_result import OpenAIResponsesStreamResult
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.infra.logging.responses_upstream_raw_response import (
    log_upstream_responses_raw_response,
)
from stabledge_mh.providers.base import BaseResponsesAdapter
from stabledge_mh.providers.llm.upstream_error_text import (
    UpstreamErrorLogContext,
    response_content_type,
)
from stabledge_mh.services.length_limit_stop import responses_hit_length_limit

from .client_factory import (
    MiniMaxClientFactory,
    MiniMaxHttpResponse,
    resolve_responses_post_url,
)
from .constants import (
    ACCEPT_JSON,
    AUTHORIZATION_BEARER_PREFIX,
    CONTENT_TYPE_JSON,
    HEADER_ACCEPT,
    HEADER_AUTHORIZATION,
    HEADER_CONTENT_TYPE,
)
from .error_mapping import classify_http_error, parse_error_body
from .field_mapping import check_base_resp_error


class MiniMaxResponsesAdapter(BaseResponsesAdapter):
    """Call MiniMax's native ``/v1/responses`` API without Chat conversion."""

    mcp_continuation_mode = "full_input_history"

    def __init__(self, client_factory: MiniMaxClientFactory) -> None:
        self._client_factory = client_factory

    async def generate_responses(
        self,
        request: OpenAIResponsesRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> OpenAIResponsesResult:
        body = _build_body(request, stream=False)
        response = await self._client_factory.post_responses(
            url=resolve_responses_post_url(credential.base_url),
            json_body=body,
            headers=_headers(credential.api_key),
            timeout_seconds=float(relay_context.timeout_seconds),
        )
        self._raise_if_error(response, relay_context)
        raw = response.json_body
        if raw is None:
            raise NonRetryableProviderException(
                message="MiniMax responses returned an invalid JSON body",
                code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
            )
        base_resp_error = check_base_resp_error(raw)
        if base_resp_error is not None:
            raise NonRetryableProviderException(
                message=base_resp_error,
                code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
                status_code=response.status_code,
            )
        log_upstream_responses_raw_response(
            raw=raw,
            relay_context=relay_context,
            credential=credential,
            log_namespace="model_hub.minimax_responses",
        )
        output_items = _output_items(raw)
        tool_calls = _tool_calls(output_items)
        output_text = _output_text(raw, output_items)
        usage = _usage(raw.get("usage"))
        if not output_text.strip() and not tool_calls and not responses_hit_length_limit(raw):
            raise NonRetryableProviderException(
                message="MiniMax responses contains no output text",
                code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
                usage=usage,
            )
        return OpenAIResponsesResult(
            response_id=_as_str(raw.get("id")),
            output_text=output_text,
            provider=ProviderEnum.MINIMAX.value,
            model=_as_str(raw.get("model")) or relay_context.provider_model,
            status=_as_str(raw.get("status")) or "completed",
            usage=usage,
            output_items=output_items,
            tool_calls=tool_calls,
            raw_response=raw,
        )

    async def generate_responses_stream(
        self,
        request: OpenAIResponsesRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> OpenAIResponsesStreamResult:
        body = _build_body(request, stream=True)
        usage = {"input_tokens": 0, "output_tokens": 0, "total_tokens": 0, "reasoning_tokens": 0}
        metadata: dict[str, str | None] = {"response_id": None, "status": "in_progress"}

        async def _events():
            try:
                async with self._client_factory.stream_responses(
                    url=resolve_responses_post_url(credential.base_url),
                    json_body=body,
                    headers=_headers(credential.api_key),
                    timeout_seconds=float(relay_context.timeout_seconds),
                ) as response:
                    if not 200 <= response.status_code < 300:
                        body_bytes = await response.aread_body()
                        self._raise_if_error(
                            MiniMaxHttpResponse(
                                response.status_code,
                                response.response_headers,
                                body_bytes,
                                body_bytes.decode("utf-8", errors="replace"),
                                None,
                            ),
                            relay_context,
                        )
                    async for line in response.aiter_lines():
                        if not line.startswith("data:"):
                            continue
                        payload = line[5:].strip()
                        if not payload or payload == "[DONE]":
                            continue
                        event = _parse_event(payload)
                        if event is not None:
                            _collect_completed_metadata(event, metadata, usage)
                        yield payload
            except (NonRetryableProviderException, RetryableProviderException):
                raise
            except Exception as exc:
                raise RetryableProviderException(
                    message=f"MiniMax responses stream call failed: {exc}",
                    code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
                ) from exc
            finally:
                if usage["total_tokens"] == 0:
                    usage["total_tokens"] = usage["input_tokens"] + usage["output_tokens"]
                if metadata["status"] == "in_progress":
                    metadata["status"] = "completed"

        return OpenAIResponsesStreamResult(
            events=_events(),
            provider=relay_context.provider.value,
            model=relay_context.provider_model,
            usage=usage,
            metadata=metadata,
        )

    @staticmethod
    def _raise_if_error(
        response: MiniMaxHttpResponse,
        relay_context: RelayContext | None = None,
    ) -> None:
        if 200 <= response.status_code < 300:
            return
        # 非 JSON 体不拼入 message；JSON 内嵌 HTML 在 ``parse_error_body`` 内收敛为短文案。
        error_body = parse_error_body(
            response.body_bytes,
            status_code=response.status_code,
            content_type=response_content_type(response.headers),
            log_context=UpstreamErrorLogContext.from_relay_context(relay_context),
        )
        classification = classify_http_error(response.status_code, error_body)
        message = classification.message or (
            f"MiniMax responses request failed with HTTP {response.status_code}"
        )
        exception_type = (
            RetryableProviderException
            if classification.retryable
            else NonRetryableProviderException
        )
        raise exception_type(
            message=message,
            code=classification.code,
            status_code=response.status_code,
        )


def _build_body(request: OpenAIResponsesRequest, *, stream: bool) -> dict[str, Any]:
    if request.previous_response_id is not None:
        raise NonRetryableProviderException(
            message="MiniMax Responses does not support previous_response_id; provide full input history instead",
            code=ErrorCodeEnum.VALIDATION_ERROR,
        )
    body: dict[str, Any] = {"model": request.model, "input": request.input, "stream": stream}
    for field in (
        "instructions",
        "reasoning",
        "tools",
        "tool_choice",
        "temperature",
        "max_output_tokens",
    ):
        value = getattr(request, field)
        if value is not None:
            body[field] = value
    return body


def _headers(api_key: str) -> dict[str, str]:
    return {
        HEADER_CONTENT_TYPE: CONTENT_TYPE_JSON,
        HEADER_ACCEPT: ACCEPT_JSON,
        HEADER_AUTHORIZATION: f"{AUTHORIZATION_BEARER_PREFIX}{api_key}",
    }


def _output_items(raw: dict[str, Any]) -> list[dict[str, Any]]:
    output = raw.get("output")
    return [item for item in output if isinstance(item, dict)] if isinstance(output, list) else []


def _tool_calls(output_items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []
    for item in output_items:
        if item.get("type") != "function_call":
            continue
        call_id = _as_str(item.get("call_id"))
        name = _as_str(item.get("name"))
        if call_id and name:
            calls.append({"id": call_id, "name": name, "arguments": item.get("arguments") or "{}"})
    return calls


def _output_text(raw: dict[str, Any], output_items: list[dict[str, Any]]) -> str:
    if isinstance(raw.get("output_text"), str):
        return raw["output_text"]
    text: list[str] = []
    for item in output_items:
        content = item.get("content")
        if not isinstance(content, list):
            continue
        for block in content:
            if (
                isinstance(block, dict)
                and block.get("type") in {"output_text", "text"}
                and isinstance(block.get("text"), str)
            ):
                text.append(block["text"])
    return "".join(text)


def _usage(payload: object) -> dict[str, int]:
    raw = payload if isinstance(payload, dict) else {}
    output_details = raw.get("output_tokens_details")
    output_details = output_details if isinstance(output_details, dict) else {}
    usage = {
        "input_tokens": int(raw.get("input_tokens", 0) or 0),
        "output_tokens": int(raw.get("output_tokens", 0) or 0),
        "total_tokens": int(raw.get("total_tokens", 0) or 0),
        "reasoning_tokens": int(output_details.get("reasoning_tokens", 0) or 0),
    }
    input_details = _input_token_details(raw)
    cache_creation = _first_present_usage_int(
        raw,
        input_details,
        ("cache_creation_input_tokens", "cache_creation_tokens", "cache_write_input_tokens"),
    )
    if cache_creation is not None:
        usage["cache_creation_input_tokens"] = cache_creation
    cache_read = _first_present_usage_int(
        raw,
        input_details,
        ("cache_read_input_tokens", "cached_input_tokens", "cached_tokens"),
    )
    if cache_read is not None:
        usage["cache_read_input_tokens"] = cache_read
    return usage


def _input_token_details(raw: dict[str, Any]) -> dict[str, Any]:
    for key in ("input_tokens_details", "prompt_tokens_details"):
        details = raw.get(key)
        if isinstance(details, dict):
            return details
    return {}


def _first_present_usage_int(
    raw: dict[str, Any],
    details: dict[str, Any],
    keys: tuple[str, ...],
) -> int | None:
    for source in (raw, details):
        for key in keys:
            if key in source and source[key] is not None:
                try:
                    return int(source[key])
                except (TypeError, ValueError):
                    return 0
    return None


def _parse_event(payload: str) -> dict[str, Any] | None:
    try:
        event = json.loads(payload)
    except json.JSONDecodeError:
        return None
    return event if isinstance(event, dict) else None


def _collect_completed_metadata(
    event: dict[str, Any], metadata: dict[str, str | None], usage: dict[str, int]
) -> None:
    if event.get("type") != "response.completed":
        return
    response = event.get("response")
    if not isinstance(response, dict):
        return
    metadata["response_id"] = _as_str(response.get("id")) or metadata["response_id"]
    metadata["status"] = _as_str(response.get("status")) or metadata["status"]
    usage.update(_usage(response.get("usage")))


def _as_str(value: object) -> str | None:
    return str(value) if value is not None else None
