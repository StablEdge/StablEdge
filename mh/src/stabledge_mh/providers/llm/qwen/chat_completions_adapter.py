"""Qwen 原生 ``/v1/chat/completions`` 文本网关薄 wrapper。

职责（首版极简）：
  * 接受网关标准 ``ChatCompletionsRequest``（``model_id`` / ``messages`` /
    ``temperature`` / ``max_tokens``），不接受 Qwen 专属 native passthrough
    字段（``thinking`` / ``enable_thinking`` / ``thinking_budget`` /
    ``preserve_thinking`` / ``enable_search`` / 多模态 / tools 等需要
    ``/v1/messages`` 路径或后续 PR 扩展 API schema）。
  * 复用 ``QwenClientFactory`` 完成 POST / 错误映射 / metadata 富化。
  * 输出网关标准 ``ChatCompletionsResult``。

> 边界说明：此处"原生 ``/v1/chat/completions``"指当前网关已有的 chat surface，
> 而不是完整 Qwen/OpenAI native passthrough。后者需要扩展 API schema /
> command / domain request / service / response 与 stream surface，应作为
> 独立 PR 处理。Qwen 思考模式 / preserved thinking / 多模态完整能力由
> 统一 ``/v1/messages`` → ``QwenLlmAdapter`` 承接。
"""

from __future__ import annotations

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.models.chat_completions_request import ChatCompletionsRequest
from stabledge_mh.domain.models.chat_completions_result import ChatCompletionsResult
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.providers.base import BaseTextAdapter
from stabledge_mh.providers.llm.max_tokens_policy import put_optional_max_tokens
from stabledge_mh.providers.llm.openai_chat_usage import flatten_openai_chat_usage
from stabledge_mh.providers.llm.upstream_error_text import (
    UpstreamErrorLogContext,
    response_content_type,
    sanitize_upstream_error_text,
)
from stabledge_mh.services.length_limit_stop import is_length_limit_stop

from .client_factory import (
    QwenClientFactory,
    QwenHttpResponse,
    resolve_chat_completions_post_url,
)
from .constants import (
    ACCEPT_JSON,
    AUTHORIZATION_BEARER_PREFIX,
    CONTENT_TYPE_JSON,
    HEADER_ACCEPT,
    HEADER_AUTHORIZATION,
    HEADER_CONTENT_TYPE,
    REQ_KEY_ENABLE_THINKING,
    REQ_KEY_MAX_TOKENS,
    REQ_KEY_MESSAGES,
    REQ_KEY_MODEL,
    REQ_KEY_STREAM,
    REQ_KEY_TEMPERATURE,
)
from .error_mapping import classify_http_error, parse_error_body
from .metadata_enrichment import build_upstream_error_payload


class QwenChatCompletionsAdapter(BaseTextAdapter):
    """Qwen 原生 ``/v1/chat/completions`` 文本网关入口（非流式）。"""

    def __init__(self, client_factory: QwenClientFactory) -> None:
        """
        :param client_factory: 共享的 Qwen HTTP client 工厂；
            production 复用 ``QwenLlmAdapter`` 同一实例以保持 retry / timeout / 观测一致。
        """
        self._client_factory = client_factory

    async def generate(
        self,
        request: ChatCompletionsRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> ChatCompletionsResult:
        """非流式调用 Qwen Chat Completions。"""
        body = {
            REQ_KEY_MODEL: relay_context.provider_model,
            REQ_KEY_MESSAGES: [
                {"role": item.role, "content": item.content} for item in request.messages
            ],
            REQ_KEY_TEMPERATURE: request.temperature,
            REQ_KEY_STREAM: False,
            # Qwen ``qwen3`` / ``qvq`` 系思考模型默认 ``enable_thinking=true``
            # （百炼《OpenAI 兼容 - Chat》文档 "enable_thinking" 行），会把
            # ``max_tokens`` 预算消耗在 ``reasoning_content`` 上、最终返回空
            # ``content`` + ``finish_reason="length"``。在最小 surface 上显式关闭，
            # 避免静默失败；思考模式完整能力由统一 ``/v1/messages`` →
            # ``QwenLlmAdapter`` 承接。
            REQ_KEY_ENABLE_THINKING: False,
        }
        # 百炼《OpenAI 兼容 - Chat》文档 "max_tokens" 行使用 OpenAI 旧字段名；
        # 不接受 ``max_completion_tokens``。未设置时不写（P-036b）。
        put_optional_max_tokens(body, REQ_KEY_MAX_TOKENS, request.max_tokens)
        headers = {
            HEADER_CONTENT_TYPE: CONTENT_TYPE_JSON,
            HEADER_ACCEPT: ACCEPT_JSON,
            HEADER_AUTHORIZATION: f"{AUTHORIZATION_BEARER_PREFIX}{credential.api_key}",
        }
        url = resolve_chat_completions_post_url(credential.base_url)

        response = await self._client_factory.post_chat_completions(
            url=url,
            json_body=body,
            headers=headers,
            timeout_seconds=float(relay_context.timeout_seconds),
        )
        self._raise_if_error(response, relay_context)

        raw = response.json_body
        if raw is None:
            body_excerpt = sanitize_upstream_error_text(
                response.body_text,
                status_code=response.status_code,
                content_type=response_content_type(response.headers),
                max_chars=200,
                log_context=UpstreamErrorLogContext.from_relay_context(relay_context),
                source="non_json_success_body",
            )
            raise NonRetryableProviderException(
                message=(
                    "qwen chat completions response is not valid JSON "
                    f"(status={response.status_code}, body={body_excerpt})"
                ),
                code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
            )
        return _parse_chat_completion_result(
            raw=raw,
            provider_model=relay_context.provider_model,
        )

    def _raise_if_error(
        self,
        response: QwenHttpResponse,
        relay_context: RelayContext | None = None,
    ) -> None:
        if 200 <= response.status_code < 300:
            return
        # 非 JSON / HTML 错误体在 ``parse_error_body`` 内收敛为短文案（原文写日志）。
        error_info = parse_error_body(
            response.body_bytes,
            status_code=response.status_code,
            content_type=response_content_type(response.headers),
            log_context=UpstreamErrorLogContext.from_relay_context(relay_context),
        )
        classification = classify_http_error(
            response.status_code,
            error_info if isinstance(error_info, dict) else None,
        )
        message_parts = [
            f"qwen chat completions http error {response.status_code}",
        ]
        if classification.error_type:
            message_parts.append(f"type={classification.error_type}")
        if classification.message:
            message_parts.append(classification.message)
        upstream_payload = build_upstream_error_payload(error_info, response.headers)
        msg = " | ".join(message_parts)
        if classification.retryable:
            raise RetryableProviderException(
                message=msg,
                code=classification.code,
                status_code=response.status_code,
                upstream_error=upstream_payload,
            )
        raise NonRetryableProviderException(
            message=msg,
            code=classification.code,
            status_code=response.status_code,
            upstream_error=upstream_payload,
        )


def _parse_chat_completion_result(
    *,
    raw: dict,
    provider_model: str,
) -> ChatCompletionsResult:
    choices = raw.get("choices")
    first = choices[0] if isinstance(choices, list) and choices else {}
    message = first.get("message") if isinstance(first, dict) else {}
    content = message.get("content") if isinstance(message, dict) else ""
    output_text = content if isinstance(content, str) else ""
    finish_reason = str(first.get("finish_reason") or "stop")
    flat_usage = flatten_openai_chat_usage(raw.get("usage"))
    if not output_text.strip() and not is_length_limit_stop(finish_reason):
        raise NonRetryableProviderException(
            message="qwen chat completion response contains no output text",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
            usage=flat_usage,
        )
    return ChatCompletionsResult(
        output_text=output_text,
        provider=ProviderEnum.QWEN.value,
        model=str(raw.get("model") or provider_model),
        finish_reason=finish_reason,
        usage=flat_usage,
        raw_response=raw,
    )
