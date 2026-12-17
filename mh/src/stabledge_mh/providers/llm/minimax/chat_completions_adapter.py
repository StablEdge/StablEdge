"""MiniMax ``/v1/chat/completions`` 文本网关薄 wrapper。

支持 MiniMax 全部专属请求/响应字段：
  **请求端**（通过 ``extra_body`` 等价物直接注入 body）：
    * ``thinking`` —— 思考模式（M3 可关，M2.7 强制开启）。
    * ``reasoning_split`` —— 分离思考过程到 ``reasoning_details``。
    * ``mask_sensitive_info`` —— 自动屏蔽敏感信息。
  **响应端**处理：
    * ``base_resp.status_code`` —— 非零时上抛业务异常。
    * ``usage`` —— 经 ``flatten_openai_chat_usage`` 拍平（含 reasoning / 缓存命中），
      ``total_characters`` 透传。
    * 上游已计费但仍失败时，用量挂在异常上，由服务记一条失败用量（P-019）。
    * 敏感检测字段（``input_sensitive`` 等）通过 ``raw_response`` 保留。

工具：
  * 只发调用方自己给的 ``tools``；没给就不发任何工具。
  * 一次请求只调一次上游；模型返回的 tool_calls 原样交回调用方，平台不执行工具，
    正文里也不拼任何工具执行记录。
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
from stabledge_mh.domain.models.message import Message
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.providers.base import BaseTextAdapter
from stabledge_mh.providers.llm.max_tokens_policy import put_optional_max_tokens
from stabledge_mh.providers.llm.openai_chat_usage import (
    accumulate_usage,
    attach_usage_to_provider_error,
    flatten_openai_chat_usage,
)
from stabledge_mh.providers.llm.tool_schema_explicit_type import apply_tool_schema_policy_to_chat_tools
from stabledge_mh.providers.llm.upstream_error_text import (
    UpstreamErrorLogContext,
    response_content_type,
    sanitize_upstream_error_text,
)
from stabledge_mh.services.length_limit_stop import is_length_limit_stop

from .client_factory import (
    MiniMaxClientFactory,
    MiniMaxHttpResponse,
    resolve_chat_completions_post_url,
)
from .constants import (
    ACCEPT_JSON,
    AUTHORIZATION_BEARER_PREFIX,
    CONTENT_TYPE_JSON,
    HEADER_ACCEPT,
    HEADER_AUTHORIZATION,
    HEADER_CONTENT_TYPE,
    REQ_KEY_MAX_TOKENS,
    REQ_KEY_MESSAGES,
    REQ_KEY_MODEL,
    REQ_KEY_STREAM,
    REQ_KEY_TEMPERATURE,
    REQ_KEY_TOOL_CHOICE,
    REQ_KEY_TOOLS,
    THINKING_KEY_TYPE,
    THINKING_TYPE_DISABLED,
    USAGE_KEY_TOTAL_CHARACTERS,
)
from .error_mapping import (
    classify_http_error,
    parse_error_body,
)
from .extra_fields import (
    apply_mask_sensitive_info,
    apply_reasoning_split,
    apply_thinking,
)
from .field_mapping import (
    auto_multimodal_content,
    check_base_resp_error,
    decode_multimodal_content,
    strip_think_tags,
)


def _resolve_content(content: str) -> str | list[dict]:
    """解析消息 content：先解码 __MM__，再透明检测 base64 图片。

    ``__MM__`` 编码的数组直接透传。纯文本中的 data URL 被转换为
    ``[{"type":"text"}, {"type":"image_url"}]`` 数组格式。
    """
    decoded = decode_multimodal_content(content)
    if isinstance(decoded, list):
        return decoded  # __MM__ 编码 → 保持数组格式
    return auto_multimodal_content(decoded)  # 纯文本 → 检测 data URL


def _build_messages(messages: list[Message]) -> list[dict]:
    """构建消息列表。content 可能是 str 或 list[dict]（含 image_url 的多模态数组）。"""
    result: list[dict] = []
    for item in messages:
        content = _resolve_content(item.content)
        message = {"role": item.role, "content": content}
        if item.tool_calls:
            message["content"] = None
            message["tool_calls"] = item.tool_calls
        if item.tool_call_id is not None:
            message["tool_call_id"] = item.tool_call_id
        result.append(message)
    return result


class MiniMaxChatCompletionsAdapter(BaseTextAdapter):
    """MiniMax ``/v1/chat/completions`` 文本网关入口（非流式）。"""

    def __init__(self, client_factory: MiniMaxClientFactory) -> None:
        self._client_factory = client_factory

    async def generate(
        self,
        request: ChatCompletionsRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> ChatCompletionsResult:
        # 1. 构建初始请求体 ---------------------------------------------
        body = {
            REQ_KEY_MODEL: relay_context.provider_model,
            REQ_KEY_MESSAGES: _build_messages(request.messages),
            REQ_KEY_TEMPERATURE: request.temperature,
            REQ_KEY_STREAM: False,
        }
        put_optional_max_tokens(body, REQ_KEY_MAX_TOKENS, request.max_tokens)
        # MiniMax 专属字段
        if relay_context.supports_thinking and not relay_context.thinking_forced:
            apply_thinking(body, {THINKING_KEY_TYPE: THINKING_TYPE_DISABLED})
        apply_reasoning_split(body, True)
        apply_mask_sensitive_info(body, True)

        # 2. 调用方工具：只在调用方给了时发，平台不自动加工具。
        if request.tools:
            body[REQ_KEY_TOOLS] = apply_tool_schema_policy_to_chat_tools(
                request.tools, policy=relay_context.tool_schema_policy
            )
            body[REQ_KEY_TOOL_CHOICE] = "auto"

        headers = {
            HEADER_CONTENT_TYPE: CONTENT_TYPE_JSON,
            HEADER_ACCEPT: ACCEPT_JSON,
            HEADER_AUTHORIZATION: f"{AUTHORIZATION_BEARER_PREFIX}{credential.api_key}",
        }
        url = resolve_chat_completions_post_url(credential.base_url)

        # 4. 调一次上游；tool_calls 原样交回调用方，平台不执行工具。
        paid_usage: dict[str, int] = {}
        try:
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
                        "minimax chat completions response is not valid JSON "
                        f"(status={response.status_code}, body={body_excerpt})"
                    ),
                    code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
                )
            _accumulate_round_usage(paid_usage, raw.get("usage"))

            # MiniMax 业务错误（HTTP 200 但 base_resp.status_code != 0）
            base_resp_error = check_base_resp_error(raw)
            if base_resp_error is not None:
                raise NonRetryableProviderException(
                    message=base_resp_error,
                    code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
                    status_code=response.status_code,
                )

            choices = raw.get("choices")
            first = choices[0] if isinstance(choices, list) and choices else {}
            finish_reason = str(first.get("finish_reason") or "stop")
            message = first.get("message") if isinstance(first, dict) else {}
            content = message.get("content") if isinstance(message, dict) else ""
            output_text = strip_think_tags(content if isinstance(content, str) else "")
            tool_calls = message.get("tool_calls") if isinstance(message, dict) else None
            external_tool_calls = (
                _normalize_external_tool_calls(tool_calls) if isinstance(tool_calls, list) else []
            )
            model = str(raw.get("model") or relay_context.provider_model)

            if external_tool_calls:
                return ChatCompletionsResult(
                    output_text=output_text,
                    provider=ProviderEnum.MINIMAX.value,
                    model=model,
                    finish_reason=finish_reason,
                    usage=dict(paid_usage),
                    raw_response=raw,
                    tool_calls=external_tool_calls,
                )
            if not output_text.strip() and not is_length_limit_stop(finish_reason):
                raise NonRetryableProviderException(
                    message="minimax chat completion response contains no output text",
                    code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
                    usage=dict(paid_usage),
                )
            return ChatCompletionsResult(
                output_text=output_text,
                provider=ProviderEnum.MINIMAX.value,
                model=model,
                finish_reason=finish_reason,
                usage=dict(paid_usage),
                raw_response=raw,
            )
        except Exception as exc:
            mapped = _map_exception(exc)
            attach_usage_to_provider_error(mapped, paid_usage)
            raise mapped from exc

    def _raise_if_error(
        self,
        response: MiniMaxHttpResponse,
        relay_context: RelayContext | None = None,
    ) -> None:
        if 200 <= response.status_code < 300:
            return
        # 非 JSON 体不拼入 message；JSON 内嵌 HTML 在 ``parse_error_body`` 内收敛为短文案。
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
            f"minimax chat completions http error {response.status_code}",
        ]
        if classification.error_type:
            message_parts.append(f"type={classification.error_type}")
        if classification.message:
            message_parts.append(classification.message)
        msg = " | ".join(message_parts)
        if classification.retryable:
            raise RetryableProviderException(
                message=msg,
                code=classification.code,
                status_code=response.status_code,
            )
        raise NonRetryableProviderException(
            message=msg,
            code=classification.code,
            status_code=response.status_code,
        )


def _accumulate_round_usage(paid_usage: dict[str, int], usage_payload: object) -> None:
    """把一轮上游 ``usage`` 拍平后累加进 ``paid_usage``（含 ``total_characters``）。"""
    accumulate_usage(paid_usage, flatten_openai_chat_usage(usage_payload))
    characters = (
        usage_payload.get(USAGE_KEY_TOTAL_CHARACTERS) if isinstance(usage_payload, dict) else None
    )
    try:
        round_characters = max(0, int(characters or 0))
    except (TypeError, ValueError):
        round_characters = 0
    paid_usage[USAGE_KEY_TOTAL_CHARACTERS] = (
        int(paid_usage.get(USAGE_KEY_TOTAL_CHARACTERS, 0) or 0) + round_characters
    )


def _map_exception(exc: Exception) -> Exception:
    """将非 Provider 异常包装为 NonRetryableProviderException。"""
    if isinstance(exc, (NonRetryableProviderException, RetryableProviderException)):
        return exc
    return NonRetryableProviderException(
        message=f"minimax chat completions call failed: {exc}",
        code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
    )


def _normalize_external_tool_calls(tool_calls: list[object]) -> list[dict[str, str]]:
    normalized: list[dict[str, str]] = []
    for tool_call in tool_calls:
        if not isinstance(tool_call, dict):
            continue
        function = tool_call.get("function")
        if not isinstance(function, dict):
            continue
        call_id = tool_call.get("id")
        name = function.get("name")
        if call_id is None or name is None:
            continue
        normalized.append(
            {
                "id": str(call_id),
                "name": str(name),
                "arguments": str(function.get("arguments") or "{}"),
            }
        )
    return normalized
