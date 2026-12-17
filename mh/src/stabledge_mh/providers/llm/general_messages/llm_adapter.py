"""general-messages 基准 Adapter — Anthropic Messages API 完整参考实现。

职责：编排 builder / client_factory / parser / stream_parser / error_mapping，
本身不直接构造 HTTP client、不直接处理 auth、不直接解析 SSE 字节流。

子模块拆分（遵循 ``LLM工程化规范.md`` §3.2 350 行约束）：
  * 流事件累积：``stream_accumulator.py``
  * metadata / upstream_error 富化：``metadata_enrichment.py``
  * 错误分类：``error_mapping.py``
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any, ClassVar

from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.models.llm_request import LlmRequest
from stabledge_mh.domain.models.llm_result import (
    LlmResult,
    LlmStreamEvent,
    LlmStreamResult,
    LlmUsage,
)
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.providers.llm.upstream_error_text import (
    UpstreamErrorLogContext,
    response_content_type,
    sanitize_upstream_error_text,
    scrub_html_in_error_payload,
)

from . import llm_request_builder as builder
from . import llm_response_parser as parser
from . import llm_stream_parser as stream_parser
from . import stream_accumulator
from .client_factory import (
    GeneralMessagesClientFactory,
    GeneralMessagesHttpResponse,
)
from .constants import (
    BODY_KEY_STREAM,
    SSE_INTERNAL_DONE_FLAG,
    SSE_INTERNAL_INVALID_JSON_FLAG,
    SSE_INTERNAL_NON_DICT_FLAG,
    SSE_INTERNAL_RAW_KEY,
    STREAM_EVENT_ERROR,
    USAGE_KEY_SERVICE_TIER,
)
from .endpoint_profile import (
    MessagesEndpointProfile,
    log_profile_upstream,
    normalize_thinking_for_profile,
    resolve_profile_auth_style,
    resolve_profile_post_url,
)
from .error_mapping import (
    ErrorClassification,
    classify_http_error,
    classify_sse_error,
    parse_error_body,
)
from .metadata_enrichment import (
    build_upstream_error_payload,
    enrich_metadata_from_headers,
)
from .metadata_keys import (
    STREAM_METADATA_ANTHROPIC_ORG_ID,
    STREAM_METADATA_AWS_REQUEST_ID,
    STREAM_METADATA_CONTAINER,
    STREAM_METADATA_MESSAGE_ID,
    STREAM_METADATA_REQUEST_ID,
    STREAM_METADATA_SERVICE_TIER,
    STREAM_METADATA_STATUS,
    STREAM_METADATA_STOP_DETAILS,
    STREAM_METADATA_STOP_REASON,
    STREAM_METADATA_STOP_SEQUENCE,
    STREAM_STATUS_COMPLETED,
    STREAM_STATUS_IN_PROGRESS,
)
from .stream_accumulator import RESULT_REF_KEY
from .thinking_retry import thinking_signature_retry_body

logger = get_logger("model_hub.general_messages")


class GeneralMessagesAdapter:
    """Anthropic Messages API 基准 adapter（可独立运行、可独立测试）。"""

    # Non-streaming: one request, plus one resend after a thinking-signature
    # rejection (``thinking_signature_retry_body``), per key attempt (upstream_sends).
    upstream_sends_per_attempt: ClassVar[int] = 2

    def __init__(
        self,
        client_factory: GeneralMessagesClientFactory | None = None,
        endpoint_profile: MessagesEndpointProfile | None = None,
    ) -> None:
        """
        :param client_factory: HTTP client 工厂；测试时可注入 mock 实例。
        :param endpoint_profile: runtime 端点画像（URL 推导 / 强制认证 / thinking
            归一）；``None`` 保持基准行为（GENERAL / SIMPLETEST 不受影响）。
        """
        self._client_factory = client_factory or GeneralMessagesClientFactory()
        self._endpoint_profile = endpoint_profile

    # ------------------------------------------------------------------ non-stream
    async def generate(
        self,
        request: LlmRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> LlmResult:
        """非流式调用。"""
        body = builder.build_request(request, relay_context)
        self._log_request_audit(body, relay_context, stream=False)
        body.pop(BODY_KEY_STREAM, None)
        url, headers = self._prepare_upstream(body, relay_context, credential, stream=False)

        response = await self._client_factory.post_messages(
            url=url,
            json_body=body,
            headers=headers,
            timeout_seconds=float(relay_context.timeout_seconds),
        )
        retry_body = thinking_signature_retry_body(
            body,
            status_code=response.status_code,
            error_body=response.body_bytes,
            relay_context=relay_context,
            stream=False,
        )
        if retry_body is not None:
            response = await self._client_factory.post_messages(
                url=url,
                json_body=retry_body,
                headers=headers,
                timeout_seconds=float(relay_context.timeout_seconds),
            )

        self._raise_if_error(response, relay_context)

        json_body = response.json_body
        if json_body is None:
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
                    "anthropic messages response is not valid JSON "
                    f"(status={response.status_code}, body={body_excerpt})"
                ),
            )
        result = parser.parse_response(json_body, relay_context)
        enrich_metadata_from_headers(result.metadata, response.headers)
        return result

    # ---------------------------------------------------------------------- stream
    async def generate_stream(
        self,
        request: LlmRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> LlmStreamResult:
        """流式调用，返回 SSE 事件流。

        在流式语义下：
          * 4xx / 5xx 先读取 body，按 ``classify_http_error`` 抛出结构化异常
          * 累积 ``message_start`` / ``message_delta`` 得到最终 usage、模型名、
            container、stop_details、request_id 等流元数据
          * 检测到 SSE ``error`` 事件时按 ``error.type`` 决定 retryable / non-retryable
        """
        body = builder.build_request(request, relay_context)
        self._log_request_audit(body, relay_context, stream=True)
        body[BODY_KEY_STREAM] = True
        url, headers = self._prepare_upstream(body, relay_context, credential, stream=True)

        usage = LlmUsage()
        metadata: dict[str, Any] = {
            STREAM_METADATA_MESSAGE_ID: None,
            STREAM_METADATA_STATUS: STREAM_STATUS_IN_PROGRESS,
            STREAM_METADATA_STOP_REASON: None,
            STREAM_METADATA_STOP_SEQUENCE: None,
            STREAM_METADATA_STOP_DETAILS: None,
            STREAM_METADATA_CONTAINER: None,
            STREAM_METADATA_REQUEST_ID: None,
            STREAM_METADATA_ANTHROPIC_ORG_ID: None,
            STREAM_METADATA_AWS_REQUEST_ID: None,
            STREAM_METADATA_SERVICE_TIER: None,
        }

        client_factory = self._client_factory
        timeout_seconds = float(relay_context.timeout_seconds)
        raw_usage_accumulator: dict[str, Any] = {}
        # 借助可变容器，让 iterator 在 ``message_start`` 到达后回填 ``LlmStreamResult.model``。
        result_ref: dict[str, LlmStreamResult] = {}

        async def _event_iterator() -> AsyncIterator[LlmStreamEvent]:
            request_body = body
            for attempt in range(2):
                async with client_factory.stream_messages(
                    url=url,
                    json_body=request_body,
                    headers=headers,
                    timeout_seconds=timeout_seconds,
                ) as streaming:
                    response_headers = streaming.response_headers
                    # 200 路径与错误路径都先从 HTTP header 抽取 ``request-id``；
                    # 后续 SSE 事件回填或 body parse 都不会覆盖这一权威来源。
                    enrich_metadata_from_headers(metadata, response_headers)
                    if streaming.status_code >= 400:
                        error_body = await streaming.aread_body()
                        retry_body = (
                            thinking_signature_retry_body(
                                request_body,
                                status_code=streaming.status_code,
                                error_body=error_body,
                                relay_context=relay_context,
                                stream=True,
                            )
                            if attempt == 0
                            else None
                        )
                        if retry_body is not None:
                            request_body = retry_body
                            continue
                        self._raise_for_http_error(
                            streaming.status_code,
                            error_body,
                            response_headers,
                            relay_context=relay_context,
                        )

                    async for event in stream_parser.parse_stream(streaming.aiter_lines()):
                        if event.event_type == STREAM_EVENT_ERROR:
                            self._raise_for_sse_error(
                                event.data, response_headers, relay_context=relay_context
                            )
                        # 流式协议层（``stream_parser``）已用占位 flag 标记畸形 SSE；
                        # adapter 层根据 Anthropic《Streaming Messages》文档的协议假设
                        # （所有协议事件 JSON 必须有效）执行 fail-fast，防止下游基于
                        # 残缺数据做错误的累积或路由。
                        if (
                            event.data.get(SSE_INTERNAL_INVALID_JSON_FLAG) is True
                            or event.data.get(SSE_INTERNAL_NON_DICT_FLAG) is True
                        ):
                            raise NonRetryableProviderException(
                                message=(
                                    "anthropic messages stream event is malformed "
                                    f"(event_type={event.event_type}, "
                                    f"raw={event.data.get(SSE_INTERNAL_RAW_KEY)!r})"
                                ),
                            )
                        stream_accumulator.accumulate_event(
                            event,
                            usage,
                            metadata,
                            raw_usage_accumulator,
                            result_ref,
                        )
                        if event.data.get(SSE_INTERNAL_DONE_FLAG) is True:
                            break
                        yield event
                break

            if raw_usage_accumulator:
                usage.raw_usage = raw_usage_accumulator
                tier = raw_usage_accumulator.get(USAGE_KEY_SERVICE_TIER)
                if isinstance(tier, str) and tier:
                    metadata[STREAM_METADATA_SERVICE_TIER] = tier
            if metadata[STREAM_METADATA_STATUS] == STREAM_STATUS_IN_PROGRESS:
                metadata[STREAM_METADATA_STATUS] = STREAM_STATUS_COMPLETED

        stream_result = LlmStreamResult(
            events=_event_iterator(),
            provider=relay_context.provider.value,
            model=relay_context.provider_model,
            usage=usage,
            metadata=metadata,
        )
        result_ref[RESULT_REF_KEY] = stream_result
        return stream_result

    # --------------------------------------------------------------------- helpers
    def _prepare_upstream(
        self,
        body: dict[str, Any],
        relay_context: RelayContext,
        credential: ProviderCredential,
        *,
        stream: bool,
    ) -> tuple[str, dict[str, str]]:
        """Resolve POST URL + headers; apply the runtime endpoint profile if any."""
        profile = self._endpoint_profile
        auth_style = resolve_profile_auth_style(profile)
        headers = builder.build_headers(
            relay_context, credential, is_stream=stream, auth_style=auth_style
        )
        url = resolve_profile_post_url(credential.base_url, profile)
        if profile is not None:
            audit = normalize_thinking_for_profile(body, profile)
            log_profile_upstream(
                profile,
                body,
                relay_context,
                url=url,
                auth_style=auth_style,
                stream=stream,
                audit=audit,
            )
        return url, headers

    @staticmethod
    def _log_request_audit(
        body: dict[str, Any],
        relay_context: RelayContext,
        *,
        stream: bool,
    ) -> None:
        audit = builder.pop_request_audit(body)
        if not audit:
            return
        logger.warning(
            "provider request rewritten provider=%s model=%s stream=%s audit=%s "
            "trace_id=%s request_id=%s",
            relay_context.provider.value,
            relay_context.provider_model,
            stream,
            audit,
            relay_context.trace_id,
            relay_context.request_id,
        )

    def _raise_if_error(
        self,
        response: GeneralMessagesHttpResponse,
        relay_context: RelayContext | None = None,
    ) -> None:
        """非流式响应错误检查。"""
        if 200 <= response.status_code < 300:
            return
        self._raise_for_http_error(
            response.status_code,
            response.body_bytes,
            response.headers,
            relay_context=relay_context,
        )

    def _raise_for_http_error(
        self,
        status_code: int,
        body: bytes,
        headers: dict[str, str] | None = None,
        *,
        relay_context: RelayContext | None = None,
    ) -> None:
        """根据 HTTP 状态码 + body + headers 构造结构化异常。

        ``request-id`` HTTP header（``1.API_overview.md`` §Response headers）即使错误响应
        也始终存在，**优先于** body 中的 ``request_id`` 字段作为异常上下文。
        """
        # 非 JSON / HTML 错误体在 ``parse_error_body`` 内收敛为短文案（原文写日志）。
        error_info = parse_error_body(
            body,
            status_code=status_code,
            content_type=response_content_type(headers),
            log_context=UpstreamErrorLogContext.from_relay_context(relay_context),
        )
        classification = classify_http_error(
            status_code, error_info if isinstance(error_info, dict) else None
        )
        message = _format_error_message(
            prefix=f"anthropic messages http error {status_code}",
            classification=classification,
            error_info=error_info,
        )
        upstream_payload = build_upstream_error_payload(error_info, headers)
        self._raise_classified(
            classification=classification,
            message=message,
            status_code=status_code,
            upstream_payload=upstream_payload,
        )

    def _raise_for_sse_error(
        self,
        data: dict[str, Any],
        headers: dict[str, str] | None = None,
        *,
        relay_context: RelayContext | None = None,
    ) -> None:
        """SSE ``error`` 事件 → ProviderException。

        ``error.type`` 已知时使用 ``classify_sse_error`` 给出精确分类；未知时
        保守归为可重试，避免吞掉网关瞬时故障。``headers`` 来自流式连接首响应（200），
        但 HTTP ``request-id`` 在 SSE 上下文中仍有效，用于异常追踪。
        """
        # SSE error 事件内嵌的 HTML 错误页先收敛为短文案，避免进入下游 error 帧。
        if isinstance(data, dict):
            data = (
                scrub_html_in_error_payload(
                    data,
                    log_context=UpstreamErrorLogContext.from_relay_context(relay_context),
                    source="sse_error_event",
                )
                or data
            )
        classification = classify_sse_error(data if isinstance(data, dict) else None)
        message = _format_error_message(
            prefix="anthropic messages stream error event",
            classification=classification,
            error_info=data if isinstance(data, dict) else None,
        )
        upstream_payload = build_upstream_error_payload(
            data if isinstance(data, dict) else None,
            headers,
        )
        self._raise_classified(
            classification=classification,
            message=message,
            status_code=None,
            upstream_payload=upstream_payload,
        )

    def _raise_classified(
        self,
        *,
        classification: ErrorClassification,
        message: str,
        status_code: int | None,
        upstream_payload: dict[str, Any] | None,
    ) -> None:
        if classification.retryable:
            raise RetryableProviderException(
                message=message,
                code=classification.code,
                status_code=status_code,
                upstream_error=upstream_payload,
            )
        raise NonRetryableProviderException(
            message=message,
            code=classification.code,
            status_code=status_code,
            upstream_error=upstream_payload,
        )


def _format_error_message(
    *,
    prefix: str,
    classification: ErrorClassification,
    error_info: Any,
) -> str:
    parts: list[str] = [prefix]
    if classification.error_type:
        parts.append(f"type={classification.error_type}")
    if classification.message:
        parts.append(classification.message)
    elif isinstance(error_info, dict) and "raw_text" in error_info:
        parts.append(str(error_info["raw_text"]))
    if classification.request_id:
        parts.append(f"request_id={classification.request_id}")
    return " | ".join(parts)
