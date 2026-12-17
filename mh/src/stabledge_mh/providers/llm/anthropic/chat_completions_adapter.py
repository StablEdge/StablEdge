from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import RetryableProviderException
from stabledge_mh.domain.models.chat_completions_request import ChatCompletionsRequest
from stabledge_mh.domain.models.chat_completions_result import ChatCompletionsResult
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.providers.base import BaseTextAdapter
from stabledge_mh.providers.llm.anthropic.client_factory import AnthropicClientFactory
from stabledge_mh.providers.llm.anthropic.response_assembler import AnthropicResponseAssembler
from stabledge_mh.providers.llm.max_tokens_policy import required_max_tokens


class AnthropicChatCompletionsAdapter(BaseTextAdapter):
    def __init__(
        self,
        client_factory: AnthropicClientFactory,
        response_assembler: AnthropicResponseAssembler,
    ) -> None:
        """
        :param client_factory: builds Anthropic SDK clients per credential.
        :param response_assembler: maps raw Messages JSON to chat completion results.
        """
        self._client_factory = client_factory
        self._response_assembler = response_assembler

    async def generate(
        self,
        request: ChatCompletionsRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> ChatCompletionsResult:
        """
        Adapt chat-completions-shaped requests onto Anthropic Messages API.

        :param request: gateway chat request with simple string messages.
        :param relay_context: timeout and upstream model metadata.
        :param credential: API key row for Anthropic.
        :return: ``ChatCompletionsResult`` assembled from the Messages response.
        :raises RetryableProviderException: when the SDK raises unexpectedly.
        """
        client = self._client_factory.create(
            api_key=credential.api_key,
            timeout_seconds=relay_context.timeout_seconds,
            base_url=credential.base_url,
            auth_style=credential.anthropic_api_auth,
        )
        try:
            raw = await client.messages_create(
                model=relay_context.provider_model,
                messages=[{"role": m.role, "content": m.content} for m in request.messages],
                temperature=request.temperature,
                max_tokens=required_max_tokens(
                    request.max_tokens, relay_context.context_window_tokens
                ),
            )
        except Exception as exc:
            raise RetryableProviderException(
                message=f"anthropic sdk call failed: {exc}",
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            ) from exc
        return self._response_assembler.assemble(raw, provider_model=relay_context.provider_model)
