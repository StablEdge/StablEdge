"""DeepSeek LLM Adapter — DeepSeek Chat Completions 兼容协议（含 DeepSeek 专属字段）。

职责：编排 builder / client_factory / parser / stream_parser /
stream_event_converter / error_mapping / metadata enrichment，本身不直接构造
HTTP client、不直接处理 auth、不直接解析 SSE 字节流，也不直接做字段转换。

入口预检允许 user 消息中的 Base64 或 URL ``image`` block（由 converter
转换成 DeepSeek ``image_url`` part），继续拒绝 assistant 图片以及
``document`` / ``video`` block。
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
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
from stabledge_mh.providers.llm.upstream_error_text import (
    UpstreamErrorLogContext,
    response_content_type,
    sanitize_upstream_error_text,
    scrub_html_in_error_payload,
)

from . import llm_request_builder as builder
from . import llm_response_parser as parser
from . import llm_stream_parser as stream_parser
from . import stream_event_converter as event_converter
from .client_factory import (
    DeepSeekClientFactory,
    DeepSeekHttpResponse,
    resolve_chat_completions_post_url,
)
from .constants import MSG_EVENT_ERROR, REQ_KEY_STREAM, RESPONSE_KEY_USAGE
from .error_mapping import (
    ErrorClassification,
    classify_http_error,
    classify_sse_error,
    parse_error_body,
)
from .field_mapping import UNSUPPORTED_MULTIMODAL_BLOCK_TYPES
from .metadata_enrichment import (
    build_upstream_error_payload,
    enrich_metadata_from_headers,
    enrich_metadata_from_usage,
)
from .metadata_keys import (
    STREAM_METADATA_RESPONSE_ID,
    STREAM_METADATA_STATUS,
    STREAM_METADATA_STOP_REASON,
    STREAM_METADATA_SYSTEM_FINGERPRINT,
    STREAM_STATUS_COMPLETED,
    STREAM_STATUS_IN_PROGRESS,
)
from .stream_accumulator import accumulate_converted_event, accumulate_raw_chunk


class DeepSeekLlmAdapter:
    """DeepSeek Chat Completions API LLM adapter（可独立运行、可独立测试）。"""

    def __init__(
        self,
        client_factory: DeepSeekClientFactory | None = None,
    ) -> None:
        self._client_factory = client_factory or DeepSeekClientFactory()

    # ------------------------------------------------------------------ non-stream
    async def generate(
        self,
        request: LlmRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> LlmResult:
        """非流式调用。"""
        self._validate_multimodal_input(request)
        body = builder.build_request(request, relay_context)
        body.pop(REQ_KEY_STREAM, None)
        body.pop("stream_options", None)
        outbound = builder.strip_internal_fields(body)
        headers = builder.build_headers(relay_context, credential, is_stream=False)
        url = resolve_chat_completions_post_url(credential.base_url)

        response = await self._client_factory.post_chat_completions(
            url=url,
            json_body=outbound,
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
                    "deepseek chat completions response is not valid JSON "
                    f"(status={response.status_code}, body={body_excerpt})"
                ),
            )
        result = parser.parse_response(json_body, relay_context)
        enrich_metadata_from_headers(result.metadata, response.headers)
        enrich_metadata_from_usage(result.metadata, json_body.get(RESPONSE_KEY_USAGE))
        return result

    # ---------------------------------------------------------------------- stream
    async def generate_stream(
        self,
        request: LlmRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> LlmStreamResult:
        """流式调用，返回 Anthropic 风格统一事件流。"""
        self._validate_multimodal_input(request)
        body = builder.build_request(request, relay_context)
        body[REQ_KEY_STREAM] = True
        outbound = builder.strip_internal_fields(body)
        headers = builder.build_headers(relay_context, credential, is_stream=True)
        url = resolve_chat_completions_post_url(credential.base_url)

        usage = LlmUsage()
        metadata: dict[str, Any] = {
            STREAM_METADATA_RESPONSE_ID: None,
            STREAM_METADATA_STATUS: STREAM_STATUS_IN_PROGRESS,
            STREAM_METADATA_STOP_REASON: None,
            STREAM_METADATA_SYSTEM_FINGERPRINT: None,
        }

        client_factory = self._client_factory
        timeout_seconds = float(relay_context.timeout_seconds)
        raw_usage_accumulator: dict[str, Any] = {}
        state = event_converter.StreamConversionState()

        async def _event_iterator() -> AsyncIterator[LlmStreamEvent]:
            async with client_factory.stream_chat_completions(
                url=url,
                json_body=outbound,
                headers=headers,
                timeout_seconds=timeout_seconds,
            ) as streaming:
                response_headers = streaming.response_headers
                enrich_metadata_from_headers(metadata, response_headers)
                if streaming.status_code >= 400:
                    error_body = await streaming.aread_body()
                    self._raise_for_http_error(
                        streaming.status_code,
                        error_body,
                        response_headers,
                        relay_context=relay_context,
                    )

                async for raw_event in stream_parser.parse_stream(streaming.aiter_lines()):
                    accumulate_raw_chunk(raw_event, usage, metadata, raw_usage_accumulator)
                    for converted in event_converter.handle(
                        raw_event.event_type, raw_event.data, state
                    ):
                        if converted.event_type == MSG_EVENT_ERROR:
                            self._raise_for_sse_error(
                                converted.data, response_headers, relay_context=relay_context
                            )
                        accumulate_converted_event(converted, metadata)
                        yield converted

                for converted in event_converter.finalize(state):
                    accumulate_converted_event(converted, metadata)
                    yield converted

            if raw_usage_accumulator:
                usage.raw_usage = raw_usage_accumulator
            if metadata[STREAM_METADATA_STATUS] == STREAM_STATUS_IN_PROGRESS:
                metadata[STREAM_METADATA_STATUS] = STREAM_STATUS_COMPLETED

        return LlmStreamResult(
            events=_event_iterator(),
            provider=relay_context.provider.value,
            model=relay_context.provider_model,
            usage=usage,
            metadata=metadata,
        )

    # --------------------------------------------------------------------- helpers
    def _validate_multimodal_input(self, request: LlmRequest) -> None:
        """允许 user 图片，拒绝未支持的媒体角色和类型。"""
        for message in request.messages:
            if not isinstance(message, dict):
                continue
            role = str(message.get("role") or "")
            content = message.get("content")
            if not isinstance(content, list):
                continue
            for block in content:
                if not isinstance(block, dict):
                    continue
                block_type = str(block.get("type") or "")
                if block_type == "image" and role == "user":
                    continue
                if block_type in UNSUPPORTED_MULTIMODAL_BLOCK_TYPES:
                    raise NonRetryableProviderException(
                        message=(
                            "deepseek unified vision supports image blocks only in "
                            "user messages; unsupported "
                            f"role={role!r}, type={block_type!r}"
                        ),
                        code=ErrorCodeEnum.VALIDATION_ERROR,
                        status_code=400,
                    )

    def _raise_if_error(
        self,
        response: DeepSeekHttpResponse,
        relay_context: RelayContext | None = None,
    ) -> None:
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
        """根据 HTTP 状态码 + body ``error.type`` 构造结构化异常。"""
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
            prefix=f"deepseek chat completions http error {status_code}",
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
        """SSE ``error`` 事件 → 结构化异常（带精确 ``ErrorCodeEnum``）。"""
        # SSE error 事件内嵌的 HTML 错误页先收敛为短文案，避免进入下游 error 帧。
        if isinstance(data, dict):
            data = scrub_html_in_error_payload(
                data,
                log_context=UpstreamErrorLogContext.from_relay_context(relay_context),
                source="sse_error_event",
            ) or data
        classification = classify_sse_error(data if isinstance(data, dict) else None)
        message = _format_error_message(
            prefix="deepseek chat completions stream error event",
            classification=classification,
            error_info=data if isinstance(data, dict) else None,
        )
        upstream_payload = build_upstream_error_payload(
            data if isinstance(data, dict) else None, headers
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
    """统一拼接错误消息，附带 type / message / request_id 诊断字段。"""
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
