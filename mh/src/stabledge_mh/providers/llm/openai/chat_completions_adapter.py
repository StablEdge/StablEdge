from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.models.chat_completions_request import ChatCompletionsRequest
from stabledge_mh.domain.models.chat_completions_result import ChatCompletionsResult
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.providers.base import BaseTextAdapter
from stabledge_mh.providers.llm.openai.client_factory import OpenAIClientFactory
from stabledge_mh.providers.llm.tool_schema_explicit_type import apply_tool_schema_policy_to_chat_tools
from stabledge_mh.services.cache_usage import merge_cache_usage
from stabledge_mh.services.length_limit_stop import is_length_limit_stop
from stabledge_mh.services.reasoning_usage import merge_reasoning_usage


class OpenAIChatCompletionsAdapter(BaseTextAdapter):
    def __init__(self, client_factory: OpenAIClientFactory) -> None:
        """
        :param client_factory: factory that builds per-credential OpenAI HTTP clients.
        """
        self._client_factory = client_factory

    async def generate(
        self,
        request: ChatCompletionsRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> ChatCompletionsResult:
        """
        Call OpenAI-compatible chat completions and normalize the gateway result.

        :param request: domain chat request with messages and sampling params.
        :param relay_context: timeout and upstream model metadata.
        :param credential: API key row including ``base_url``.
        :return: ``ChatCompletionsResult`` with text and usage.
        :raises RetryableProviderException: when the SDK raises unexpectedly.
        :raises NonRetryableProviderException: when the model returns no text.
        """
        client = self._client_factory.create(
            api_key=credential.api_key,
            timeout_seconds=relay_context.timeout_seconds,
            base_url=credential.base_url,
        )
        try:
            call_kwargs: dict[str, Any] = {
                "model": relay_context.provider_model,
                "messages": _build_messages(request.messages),
                "temperature": request.temperature,
            }
            if request.max_tokens is not None:
                call_kwargs["max_tokens"] = request.max_tokens
            if request.tools:
                call_kwargs["tools"] = apply_tool_schema_policy_to_chat_tools(
                    request.tools, policy=relay_context.tool_schema_policy
                )
            raw = await client.chat_completions_generate(**call_kwargs)
        except Exception as exc:
            raise RetryableProviderException(
                message=f"openai sdk call failed: {exc}",
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            ) from exc

        tool_calls = _normalize_tool_calls(raw.tool_calls)
        usage = {
            "input_tokens": raw.input_tokens,
            "output_tokens": raw.output_tokens,
            "total_tokens": raw.total_tokens,
        }
        raw_usage = raw.raw_response.get("usage")
        if isinstance(raw_usage, dict):
            merge_reasoning_usage(usage, raw_usage)
            merge_cache_usage(usage, raw_usage)
        if (
            not raw.output_text.strip()
            and not tool_calls
            and not is_length_limit_stop(raw.finish_reason)
        ):
            raise NonRetryableProviderException(
                message="openai response contains no output text",
                code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
                usage=usage,
            )

        return ChatCompletionsResult(
            output_text=raw.output_text,
            provider=relay_context.provider.value,
            model=relay_context.provider_model,
            finish_reason=raw.finish_reason,
            usage=usage,
            raw_response=raw.raw_response,
            tool_calls=tool_calls,
        )


def _build_messages(messages: list[Any]) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    for item in messages:
        message: dict[str, Any] = {"role": item.role, "content": item.content}
        if item.tool_calls:
            message["content"] = None
            message["tool_calls"] = item.tool_calls
        if item.tool_call_id is not None:
            message["tool_call_id"] = item.tool_call_id
        result.append(message)
    return result


def _normalize_tool_calls(tool_calls: list[dict[str, Any]]) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    for item in tool_calls:
        function = item.get("function") if isinstance(item, dict) else None
        if not isinstance(function, dict):
            continue
        call_id, name = item.get("id"), function.get("name")
        if isinstance(call_id, str) and call_id and isinstance(name, str) and name:
            arguments = function.get("arguments")
            result.append(
                {
                    "id": call_id,
                    "name": name,
                    "arguments": arguments if isinstance(arguments, str) else "{}",
                }
            )
    return result
