from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException
from stabledge_mh.domain.models.chat_completions_result import ChatCompletionsResult
from stabledge_mh.services.length_limit_stop import is_length_limit_stop


class AnthropicResponseAssembler:
    def assemble(self, raw_response: dict, provider_model: str) -> ChatCompletionsResult:
        """
        Convert a Messages API JSON body into a chat-completions gateway result.

        :param raw_response: parsed Anthropic ``messages.create`` response dict.
        :param provider_model: upstream model name for the gateway payload.
        :return: normalized text output and token usage.
        :raises NonRetryableProviderException: for unsupported ``stop_reason`` values, or
            when no text came back and the stop was not the output-length limit.
        """
        stop_reason = raw_response.get("stop_reason", "stop")
        if stop_reason in {"tool_use", "pause_turn"}:
            raise NonRetryableProviderException(
                message=f"unsupported anthropic stop_reason: {stop_reason}",
                code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
            )

        text_blocks: list[str] = []
        for block in raw_response.get("content", []):
            if block.get("type") == "text" and block.get("text"):
                text_blocks.append(block["text"])

        usage_payload = raw_response.get("usage", {})
        input_tokens = int(usage_payload.get("input_tokens", 0))
        output_tokens = int(usage_payload.get("output_tokens", 0))
        usage = {
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "total_tokens": int(usage_payload.get("total_tokens", input_tokens + output_tokens)),
        }
        output_text = "\n".join(text_blocks).strip()
        if not output_text and not is_length_limit_stop(stop_reason):
            raise NonRetryableProviderException(
                message=f"anthropic messages contains no output text (stop_reason={stop_reason!r})",
                code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
                usage=usage,
            )
        return ChatCompletionsResult(
            output_text=output_text,
            provider=ProviderEnum.ANTHROPIC.value,
            model=provider_model,
            finish_reason=stop_reason,
            usage=usage,
            raw_response=raw_response,
        )
