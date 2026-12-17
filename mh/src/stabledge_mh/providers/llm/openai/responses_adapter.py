import json
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.models.openai_responses_request import OpenAIResponsesRequest
from stabledge_mh.domain.models.openai_responses_result import OpenAIResponsesResult
from stabledge_mh.domain.models.openai_responses_stream_result import (
    OpenAIResponsesStreamResult,
)
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.infra.logging.responses_upstream_raw_response import (
    log_upstream_responses_raw_response,
)
from stabledge_mh.providers.base import BaseResponsesAdapter
from stabledge_mh.providers.llm.openai.client_factory import OpenAIClientFactory
from stabledge_mh.providers.llm.upstream_error_text import (
    UpstreamErrorLogContext,
    sanitize_exception_text,
)
from stabledge_mh.services.cache_usage import merge_cache_usage
from stabledge_mh.services.length_limit_stop import responses_hit_length_limit


class OpenAIResponsesAdapter(BaseResponsesAdapter):
    def __init__(self, client_factory: OpenAIClientFactory) -> None:
        """
        :param client_factory: factory that builds per-credential OpenAI HTTP clients.
        """
        self._client_factory = client_factory

    async def generate_responses(
        self,
        request: OpenAIResponsesRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> OpenAIResponsesResult:
        """
        Execute a blocking Responses request and map errors to retryable types.

        :param request: normalized OpenAI Responses payload from the application layer.
        :param relay_context: timeout, trace, and upstream model metadata.
        :param credential: API key row including ``base_url``.
        :return: ``OpenAIResponsesResult`` with usage and optional tool calls.
        :raises RetryableProviderException: for rate limits, auth issues, or transient SDK errors.
        :raises NonRetryableProviderException: for client errors or empty output.
        """
        client = self._client_factory.create(
            api_key=credential.api_key,
            timeout_seconds=relay_context.timeout_seconds,
            base_url=credential.base_url,
        )
        try:
            raw = await client.responses_generate(
                model=relay_context.provider_model,
                input_payload=request.input,
                instructions=request.instructions,
                previous_response_id=request.previous_response_id,
                reasoning=request.reasoning,
                tools=request.tools,
                tool_choice=request.tool_choice,
                stream=request.stream,
                temperature=request.temperature,
                max_output_tokens=request.max_output_tokens,
                **(
                    {"prompt_cache_key": request.prompt_cache_key}
                    if request.prompt_cache_key is not None
                    else {}
                ),
            )
        except Exception as exc:
            status_code = _extract_status_code(exc)
            # HTML 错误页收敛为短文案、超长文本截断到 2000 字符，原文只写日志。
            error_text = sanitize_exception_text(
                exc,
                status_code=status_code,
                log_context=UpstreamErrorLogContext.from_relay_context(relay_context),
            )
            if status_code == 429:
                raise RetryableProviderException(
                    message=(
                        "openai responses rate limited "
                        f"(key_id={credential.key_id}, base_url={credential.base_url}): "
                        f"{error_text}"
                    ),
                    code=ErrorCodeEnum.PROVIDER_RATE_LIMITED,
                    status_code=429,
                ) from exc
            if status_code in {401, 403}:
                raise RetryableProviderException(
                    message=(
                        "openai responses provider auth failed "
                        f"(key_id={credential.key_id}, base_url={credential.base_url}): "
                        f"{error_text}"
                    ),
                    code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
                ) from exc
            if status_code in {400, 401, 403, 404, 408, 409, 422}:
                raise NonRetryableProviderException(
                    message=(
                        "openai responses request failed "
                        f"(key_id={credential.key_id}, base_url={credential.base_url}): "
                        f"{error_text}"
                    ),
                    code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
                    status_code=status_code,
                ) from exc
            raise RetryableProviderException(
                message=(
                    "openai responses sdk call failed "
                    f"(key_id={credential.key_id}, base_url={credential.base_url}): "
                    f"{error_text}"
                ),
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
                status_code=status_code,
            ) from exc

        raw_payload: dict[str, Any] = raw.raw_response if isinstance(raw.raw_response, dict) else {}
        log_upstream_responses_raw_response(
            raw=raw_payload,
            relay_context=relay_context,
            credential=credential,
            log_namespace="model_hub.openai_responses",
        )

        usage = {
            "input_tokens": raw.input_tokens,
            "output_tokens": raw.output_tokens,
            "total_tokens": raw.total_tokens,
            "reasoning_tokens": raw.reasoning_tokens,
            "cache_read_input_tokens": raw.cache_read_input_tokens,
            "cache_creation_input_tokens": raw.cache_creation_input_tokens,
        }
        if (
            not raw.output_text.strip()
            and not raw.tool_calls
            and not responses_hit_length_limit(raw_payload)
        ):
            raise NonRetryableProviderException(
                message="openai responses contains no output text",
                code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
                usage=usage,
            )

        return OpenAIResponsesResult(
            response_id=raw.response_id,
            output_text=raw.output_text,
            provider=relay_context.provider.value,
            model=relay_context.provider_model,
            status=raw.status,
            usage=usage,
            output_items=raw.output_items,
            tool_calls=raw.tool_calls,
            raw_response=raw.raw_response,
        )

    async def generate_responses_stream(
        self,
        request: OpenAIResponsesRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> OpenAIResponsesStreamResult:
        """
        Stream Responses SSE events while tracking usage and response metadata.

        :param request: normalized OpenAI Responses payload (stream implied).
        :param relay_context: timeout, trace, and upstream model metadata.
        :param credential: API key row including ``base_url``.
        :return: ``OpenAIResponsesStreamResult`` with async JSON event strings.
        """
        client = self._client_factory.create(
            api_key=credential.api_key,
            timeout_seconds=relay_context.timeout_seconds,
            base_url=credential.base_url,
        )
        log_context = UpstreamErrorLogContext.from_relay_context(relay_context)
        try:
            upstream_events = await client.responses_stream_generate(
                model=relay_context.provider_model,
                input_payload=request.input,
                instructions=request.instructions,
                previous_response_id=request.previous_response_id,
                reasoning=request.reasoning,
                tools=request.tools,
                tool_choice=request.tool_choice,
                stream=request.stream,
                temperature=request.temperature,
                max_output_tokens=request.max_output_tokens,
                **(
                    {"prompt_cache_key": request.prompt_cache_key}
                    if request.prompt_cache_key is not None
                    else {}
                ),
            )
        except Exception as exc:
            raise _map_stream_error(exc, log_context=log_context) from exc

        usage: dict[str, int] = {
            "input_tokens": 0,
            "output_tokens": 0,
            "total_tokens": 0,
            "reasoning_tokens": 0,
            "cache_read_input_tokens": 0,
            "cache_creation_input_tokens": 0,
        }
        metadata: dict[str, str | None] = {
            "response_id": None,
            "status": "in_progress",
        }
        output_text_parts: list[str] = []

        async def _iterate_events():
            """
            Enrich streaming metadata, merge usage from ``response.completed``, yield JSON lines.

            :return: async generator of JSON strings (one per upstream event).
            """
            try:
                async for event in upstream_events:
                    event_type = str(event.get("type", ""))
                    if event_type == "response.output_text.delta":
                        delta = event.get("delta")
                        if isinstance(delta, str) and delta:
                            output_text_parts.append(delta)
                    elif event_type == "response.completed":
                        response = event.get("response")
                        if isinstance(response, dict):
                            response_id = response.get("id")
                            if response_id is not None:
                                metadata["response_id"] = str(response_id)
                            status = response.get("status")
                            if status is not None:
                                metadata["status"] = str(status)
                            _merge_usage(usage, response.get("usage"))

                    yield json.dumps(event, ensure_ascii=False)
            except (RetryableProviderException, NonRetryableProviderException):
                raise
            except Exception as exc:
                # client_factory 在首次迭代时才发现 HTTP 错误，抛出携带 ``status_code``
                # 的 RuntimeError(原始 body)。仅这类异常在此分类（含 52x → retryable）并
                # 清洗 HTML；无 status 的异常（httpx 传输错误等）原样透传，保持
                # service 层 httpx 分支与首包前重试语义不变。
                if _extract_status_code(exc) is None:
                    raise
                raise _map_stream_error(exc, log_context=log_context) from exc

            if usage["output_tokens"] == 0 and output_text_parts:
                usage["output_tokens"] = max(1, len("".join(output_text_parts)) // 4)
            if usage["total_tokens"] == 0:
                usage["total_tokens"] = usage["input_tokens"] + usage["output_tokens"]
            if usage["total_tokens"] > 0 and usage["input_tokens"] == 0:
                usage["input_tokens"] = max(0, usage["total_tokens"] - usage["output_tokens"])
            if metadata["status"] == "in_progress":
                metadata["status"] = "completed"

        return OpenAIResponsesStreamResult(
            events=_iterate_events(),
            provider=relay_context.provider.value,
            model=relay_context.provider_model,
            usage=usage,
            metadata=metadata,
        )


def _extract_status_code(exc: Exception) -> int | None:
    """
    Best-effort read of HTTP status from SDK or ``httpx`` exceptions.

    :param exc: any exception raised during a provider call.
    :return: integer status when present, otherwise ``None``.
    """
    status_code = getattr(exc, "status_code", None)
    if isinstance(status_code, int):
        return status_code
    return None


def _map_stream_error(
    exc: Exception,
    *,
    log_context: UpstreamErrorLogContext | None = None,
) -> Exception:
    """
    Classify streaming failures into retryable vs non-retryable provider exceptions.

    :param exc: error raised while opening or reading the stream.
    :param log_context: trace / request ids for the diagnostic log of HTML / long bodies.
    :return: a ``RetryableProviderException`` or ``NonRetryableProviderException`` instance.
    """
    status_code = _extract_status_code(exc)
    error_text = sanitize_exception_text(exc, status_code=status_code, log_context=log_context)
    if status_code == 429:
        return RetryableProviderException(
            message=f"openai responses stream rate limited: {error_text}",
            code=ErrorCodeEnum.PROVIDER_RATE_LIMITED,
            status_code=429,
        )
    if status_code in {401, 403}:
        return RetryableProviderException(
            message=f"openai responses stream provider auth failed: {error_text}",
            code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
        )
    if status_code in {400, 401, 403, 404, 408, 409, 422}:
        return NonRetryableProviderException(
            message=f"openai responses stream request failed: {error_text}",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
            status_code=status_code,
        )
    return RetryableProviderException(
        message=f"openai responses stream call failed: {error_text}",
        code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
        status_code=status_code,
    )


def _merge_usage(usage: dict[str, int], usage_payload: object) -> None:
    """
    In-place update of aggregated usage counters from a Responses ``usage`` object.

    :param usage: mutable accumulator for input/output/total/reasoning tokens.
    :param usage_payload: ``usage`` dict from a completed response event, if any.
    """
    if not isinstance(usage_payload, dict):
        return
    usage["input_tokens"] = int(usage_payload.get("input_tokens", usage["input_tokens"]))
    usage["output_tokens"] = int(usage_payload.get("output_tokens", usage["output_tokens"]))
    usage["total_tokens"] = int(usage_payload.get("total_tokens", usage["total_tokens"]))
    output_details = usage_payload.get("output_tokens_details")
    if isinstance(output_details, dict):
        usage["reasoning_tokens"] = _first_token_alias(
            output_details, fallback=usage["reasoning_tokens"]
        )
    merge_cache_usage(usage, usage_payload)


def _first_token_alias(mapping: dict, *, fallback: int) -> int:
    for key in ("reasoning_tokens", "thinking_tokens", "thoughts_tokens"):
        value = mapping.get(key)
        if value is None:
            continue
        try:
            return int(value)
        except (TypeError, ValueError):
            return fallback
    return fallback
