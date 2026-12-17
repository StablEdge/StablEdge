"""DeepSeek 原生 ``/v1/chat/completions`` 文本网关薄 wrapper。

职责（首版极简）：
  * 接受网关标准 ``ChatCompletionsRequest``（``model_id`` / ``messages`` /
    ``temperature`` / ``max_tokens``），不接受 DeepSeek 专属 native passthrough
    字段（``thinking`` / ``reasoning_effort`` / ``response_format`` /
    ``user_id`` / tools 等需要 ``/v1/messages`` 路径或后续 PR 扩展 API schema）。
  * 复用 ``DeepSeekClientFactory`` 完成 POST / 错误映射 / metadata 富化。
  * 输出网关标准 ``ChatCompletionsResult``。

> 边界说明：此处"原生 ``/v1/chat/completions``"指当前网关已有的 chat surface，
> 而不是完整 DeepSeek/OpenAI native passthrough。后者需要扩展 API schema /
> command / domain request / service / response 与 stream surface，应作为
> 独立 PR 处理。
"""

from __future__ import annotations

from typing import Any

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
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.providers.base import BaseTextAdapter
from stabledge_mh.providers.llm.max_tokens_policy import put_optional_max_tokens
from stabledge_mh.providers.llm.openai_chat_usage import flatten_openai_chat_usage
from stabledge_mh.providers.llm.tool_schema_explicit_type import apply_tool_schema_policy_to_chat_tools
from stabledge_mh.providers.llm.upstream_error_text import (
    UpstreamErrorLogContext,
    response_content_type,
    sanitize_upstream_error_text,
)
from stabledge_mh.services.length_limit_stop import is_length_limit_stop

from . import extra_fields
from .client_factory import (
    DeepSeekClientFactory,
    DeepSeekHttpResponse,
    resolve_chat_completions_post_url,
)
from .constants import (
    ACCEPT_JSON,
    AUTHORIZATION_BEARER_PREFIX,
    CONTENT_TYPE_JSON,
    HEADER_ACCEPT,
    HEADER_AUTHORIZATION,
    HEADER_CONTENT_TYPE,
    MSG_KEY_REASONING_CONTENT,
    MSG_KEY_ROLE,
    MSG_KEY_TOOL_CALLS,
    REASONING_CONTENT_PLACEHOLDER,
    REQ_KEY_MAX_TOKENS,
    REQ_KEY_MESSAGES,
    REQ_KEY_MODEL,
    REQ_KEY_STREAM,
    REQ_KEY_TEMPERATURE,
    REQ_KEY_THINKING,
    REQ_KEY_TOOL_CHOICE,
    REQ_KEY_TOOLS,
    ROLE_ASSISTANT,
    THINKING_KEY_TYPE,
    THINKING_TYPE_DISABLED,
)
from .error_mapping import (
    classify_http_error,
    parse_error_body,
)
from .metadata_enrichment import build_upstream_error_payload

logger = get_logger("model_hub.deepseek")


class DeepSeekChatCompletionsAdapter(BaseTextAdapter):
    """DeepSeek 原生 ``/v1/chat/completions`` 文本网关入口（非流式）。"""

    def __init__(self, client_factory: DeepSeekClientFactory) -> None:
        self._client_factory = client_factory

    async def generate(
        self,
        request: ChatCompletionsRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> ChatCompletionsResult:
        body: dict[str, Any] = {
            REQ_KEY_MODEL: relay_context.provider_model,
            REQ_KEY_MESSAGES: _build_messages(request.messages),
            REQ_KEY_TEMPERATURE: request.temperature,
            REQ_KEY_STREAM: False,
            # 网关 ``ChatCompletionsRequest`` schema 不含 ``thinking`` 字段，但
            # ``deepseek-v4-pro`` / 后续 reasoning 系模型默认 ``thinking=enabled``
            # （``docs/Completions/1.Thinking Mode.md``），会把 ``max_tokens`` 预算
            # 消耗在 ``reasoning_content`` 上、最终返回空 ``content`` +
            # ``finish_reason="length"``。在最小 surface 上显式关闭，避免静默失败；
            # 思考模式完整能力由统一 ``/v1/messages`` → ``DeepSeekLlmAdapter`` 承接。
            REQ_KEY_THINKING: {THINKING_KEY_TYPE: THINKING_TYPE_DISABLED},
        }
        put_optional_max_tokens(body, REQ_KEY_MAX_TOKENS, request.max_tokens)
        if request.tools:
            # P-007: no model-name allowlist; tools go upstream and an upstream
            # rejection is passed through.
            body[REQ_KEY_TOOLS] = apply_tool_schema_policy_to_chat_tools(
                request.tools, policy=relay_context.tool_schema_policy
            )
            body[REQ_KEY_TOOL_CHOICE] = "auto"
        # 必须在 body 的 ``thinking`` 最终确定之后调用：按最终上送值判断思考模式。
        _backfill_reasoning_placeholders(body, relay_context)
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
                    "deepseek chat completions response is not valid JSON "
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
        response: DeepSeekHttpResponse,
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
            f"deepseek chat completions http error {response.status_code}",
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
    tool_calls = message.get("tool_calls") if isinstance(message, dict) else None
    normalized_tool_calls = _normalize_tool_calls(tool_calls)
    flat_usage = flatten_openai_chat_usage(raw.get("usage"))
    if (
        not output_text.strip()
        and not normalized_tool_calls
        and not is_length_limit_stop(finish_reason)
    ):
        raise NonRetryableProviderException(
            message="deepseek chat completion response contains no output text",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
            usage=flat_usage,
        )
    return ChatCompletionsResult(
        output_text=output_text,
        provider=ProviderEnum.DEEPSEEK.value,
        model=str(raw.get("model") or provider_model),
        finish_reason=finish_reason,
        usage=flat_usage,
        raw_response=raw,
        tool_calls=normalized_tool_calls,
    )


def _build_messages(messages: list[Any]) -> list[dict[str, Any]]:
    """Serialize the official DeepSeek/OpenAI Chat tool-call conversation history."""
    serialized: list[dict[str, Any]] = []
    for item in messages:
        message: dict[str, Any] = {"role": item.role, "content": item.content}
        if item.tool_calls:
            message["content"] = None
            message["tool_calls"] = item.tool_calls
        if item.tool_call_id is not None:
            message["tool_call_id"] = item.tool_call_id
        serialized.append(message)
    return serialized


def _backfill_reasoning_placeholders(body: dict[str, Any], relay_context: RelayContext) -> None:
    """思考模式下，给缺 ``reasoning_content`` 的 assistant tool-call 消息回填占位文本。

    与 ``llm_request_builder._backfill_reasoning_placeholders`` 同一条规则：DeepSeek
    思考模式要求带 ``tool_calls`` 的历史 assistant 消息携带 ``reasoning_content``，
    否则上游 400（``docs/Completions/1.Thinking Mode.md`` "Key Rules"）。

    * 思考开关按 body 最终的 ``thinking`` 值判断（
      :func:`extra_fields.is_thinking_mode_enabled`）；关闭时不做任何改动。
    * 只处理 ``role=assistant``、``tool_calls`` 非空、且 ``reasoning_content`` 缺失 /
      非字符串 / 只有空白的消息；已有非空 ``reasoning_content`` 的不动。
    * 不原地改消息：命中的消息先浅拷贝再写占位，并换上新的 ``messages`` 列表，
      调用方传入的对象保持原样。
    * 日志只记条数、模型与 trace/request id，不记任何文本。
    """
    if not extra_fields.is_thinking_mode_enabled(body.get(REQ_KEY_THINKING)):
        return
    messages = body.get(REQ_KEY_MESSAGES)
    if not isinstance(messages, list):
        return
    backfilled = 0
    patched: list[Any] = []
    for message in messages:
        if _needs_reasoning_placeholder(message):
            message = {**message, MSG_KEY_REASONING_CONTENT: REASONING_CONTENT_PLACEHOLDER}
            backfilled += 1
        patched.append(message)
    if not backfilled:
        return
    body[REQ_KEY_MESSAGES] = patched
    logger.info(
        "reasoning_content placeholder backfilled count=%s no_reasoning=%s "
        "model=%s trace_id=%s request_id=%s",
        backfilled,
        backfilled,
        relay_context.provider_model,
        relay_context.trace_id,
        relay_context.request_id,
    )


def _needs_reasoning_placeholder(message: Any) -> bool:
    """assistant + 非空 ``tool_calls`` + 无有效 ``reasoning_content`` 时需要占位。"""
    if not isinstance(message, dict):
        return False
    if message.get(MSG_KEY_ROLE) != ROLE_ASSISTANT:
        return False
    if not message.get(MSG_KEY_TOOL_CALLS):
        return False
    reasoning = message.get(MSG_KEY_REASONING_CONTENT)
    return not (isinstance(reasoning, str) and reasoning.strip())


def _normalize_tool_calls(value: object) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        return []
    normalized: list[dict[str, Any]] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        function = item.get("function")
        if not isinstance(function, dict):
            continue
        call_id = item.get("id")
        name = function.get("name")
        if not isinstance(call_id, str) or not call_id or not isinstance(name, str) or not name:
            continue
        arguments = function.get("arguments")
        normalized.append(
            {
                "id": call_id,
                "name": name,
                "arguments": arguments if isinstance(arguments, str) else "{}",
            }
        )
    return normalized
