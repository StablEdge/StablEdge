"""general-responses 基准 Adapter — OpenAI Responses API 完整参考实现。

职责：编排 builder / client_factory / parser / stream_parser /
stream_event_converter / error_mapping，本身不直接构造 HTTP client、
不直接处理 auth、不直接解析 SSE 字节流，也不直接做字段转换。

具体 provider 复制本目录后通常只需要：
  * 替换 ``client_factory.py``（绑定上游 SDK / 自定义 auth）
  * 若上游字段命名不同，则修改 ``messages_to_responses_converter`` /
    ``responses_to_messages_converter`` 中对应字段
其他逻辑（错误映射、流式聚合）可直接保留。
"""

from __future__ import annotations

import os
from collections import Counter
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
from . import stream_event_converter as event_converter
from .client_factory import (
    GeneralResponsesClientFactory,
    GeneralResponsesHttpResponse,
    resolve_responses_post_url,
)
from .constants import (
    MSG_EVENT_ERROR,
    RESPONSE_STATUS_COMPLETED,
    RESPONSE_STATUS_IN_PROGRESS,
    SSE_INTERNAL_INVALID_JSON_KEY,
    SSE_INTERNAL_NON_DICT_KEY,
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
    STREAM_METADATA_INCOMPLETE_REASON,
    STREAM_METADATA_RESPONSE_ID,
    STREAM_METADATA_STATUS,
    STREAM_METADATA_STOP_REASON,
)
from .stream_accumulator import accumulate_converted_event, accumulate_raw_event

logger = get_logger("model_hub.general_responses")

# [THINKING-TRACE] 原始上游 SSE/响应体转储开关：LLM_TRACE_RAW=1。
_RAW_UPSTREAM_LOG: bool = os.environ.get("LLM_TRACE_RAW", "").lower() in {
    "1",
    "true",
    "yes",
}


def _log_upstream_responses_response(raw: dict[str, Any], relay_context: RelayContext) -> None:
    """[THINKING-TRACE] 打印非流式上游(OpenAI Responses/GPT)返回结构。

    结构摘要：output 各 item 的 type 列表（含 ``reasoning``）+ usage。出现
    ``reasoning`` item 即说明 GPT 真的产生了思考。``LLM_TRACE_RAW=1`` 附完整 body。
    """
    output = raw.get("output")
    item_types = (
        [o.get("type") for o in output if isinstance(o, dict)] if isinstance(output, list) else None
    )
    logger.info(
        "[THINKING-TRACE] upstream->model-hub(gpt) response output_types=%s usage=%s "
        "status=%s trace_id=%s request_id=%s",
        item_types,
        raw.get("usage"),
        raw.get("status"),
        relay_context.trace_id,
        relay_context.request_id,
    )
    if _RAW_UPSTREAM_LOG:
        logger.info(
            "[THINKING-TRACE] upstream->model-hub(gpt) raw_body=%s trace_id=%s",
            str(raw)[:4000],
            relay_context.trace_id,
        )


class GeneralResponsesAdapter:
    """OpenAI Responses API 基准 adapter（可独立运行、可独立测试）。"""

    # Non-streaming: one direct request per key attempt, no resend (upstream_sends).
    upstream_sends_per_attempt: ClassVar[int] = 1

    def __init__(
        self,
        client_factory: GeneralResponsesClientFactory | None = None,
    ) -> None:
        """
        :param client_factory: HTTP client 工厂；测试时可注入 mock 实例。
        """
        self._client_factory = client_factory or GeneralResponsesClientFactory()

    # ------------------------------------------------------------------ non-stream
    async def generate(
        self,
        request: LlmRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> LlmResult:
        """非流式调用。"""
        body = builder.build_request(request, relay_context)
        body.pop("stream", None)  # 非流式路径强制移除
        outbound = builder.strip_internal_fields(body)
        headers = builder.build_headers(relay_context, credential, is_stream=False)
        url = resolve_responses_post_url(credential.base_url)

        response = await self._client_factory.post_responses(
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
                    "openai responses response is not valid JSON "
                    f"(status={response.status_code}, body={body_excerpt})"
                ),
            )
        _log_upstream_responses_response(json_body, relay_context)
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
        """流式调用，返回 Anthropic 风格统一事件流。

        语义：
          * 4xx / 5xx 先读取 body，按 ``classify_http_error`` 抛出结构化异常
          * 累积 ``response.created`` / ``response.completed`` 得到最终 usage 与 metadata
          * 检测到 ``response.failed`` / SSE ``error`` 时按 ``classify_sse_error``
            决定 retryable / non-retryable 并附上精确 ``ErrorCodeEnum``
          * 检测到 ``stream_parser`` 标记的 malformed JSON / 非 dict 数据时立即
            ``NonRetryableProviderException`` fail-fast，防止 converter 静默丢弃
        """
        body = builder.build_request(request, relay_context)
        body["stream"] = True
        outbound = builder.strip_internal_fields(body)
        headers = builder.build_headers(relay_context, credential, is_stream=True)
        url = resolve_responses_post_url(credential.base_url)

        usage = LlmUsage()
        metadata: dict[str, Any] = {
            STREAM_METADATA_RESPONSE_ID: None,
            STREAM_METADATA_STATUS: RESPONSE_STATUS_IN_PROGRESS,
            STREAM_METADATA_STOP_REASON: None,
            STREAM_METADATA_INCOMPLETE_REASON: None,
        }

        client_factory = self._client_factory
        timeout_seconds = float(relay_context.timeout_seconds)
        raw_usage_accumulator: dict[str, Any] = {}
        state = event_converter.StreamConversionState()

        async def _event_iterator() -> AsyncIterator[LlmStreamEvent]:
            async with client_factory.stream_responses(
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

                event_counter: Counter[str] = Counter()
                reasoning_event_count = 0
                async for raw_event in stream_parser.parse_stream(streaming.aiter_lines()):
                    if _RAW_UPSTREAM_LOG:
                        logger.info(
                            "[THINKING-TRACE] upstream->model-hub(gpt) raw_event type=%s "
                            "data=%s trace_id=%s",
                            raw_event.event_type,
                            str(raw_event.data)[:2000],
                            relay_context.trace_id,
                        )
                    event_counter[raw_event.event_type] += 1
                    if "reasoning" in str(raw_event.event_type):
                        reasoning_event_count += 1
                    # 流式协议层（``stream_parser``）已用占位 flag 标记畸形 SSE；
                    # adapter 层立刻 fail-fast，防止 converter 静默丢弃这些事件，
                    # 也避免下游 metadata / usage 基于残缺数据做错误累积。
                    if (
                        raw_event.data.get(SSE_INTERNAL_INVALID_JSON_KEY) is True
                        or raw_event.data.get(SSE_INTERNAL_NON_DICT_KEY) is True
                    ):
                        raise NonRetryableProviderException(
                            message=(
                                "openai responses stream event is malformed "
                                f"(event_type={raw_event.event_type}, "
                                f"raw={raw_event.data.get('raw')!r})"
                            ),
                        )
                    accumulate_raw_event(raw_event, usage, metadata, raw_usage_accumulator)
                    for converted in event_converter.handle(
                        raw_event.event_type, raw_event.data, state
                    ):
                        if converted.event_type == MSG_EVENT_ERROR:
                            self._raise_for_sse_error(
                                converted.data, response_headers, relay_context=relay_context
                            )
                        accumulate_converted_event(converted, metadata)
                        yield converted

                logger.info(
                    "[THINKING-TRACE] upstream->model-hub(gpt) stream summary model=%s "
                    "events=%s reasoning_events=%d reasoning_tokens=%s status=%s "
                    "trace_id=%s request_id=%s",
                    relay_context.provider_model,
                    dict(event_counter),
                    reasoning_event_count,
                    raw_usage_accumulator.get("reasoning_tokens"),
                    metadata.get(STREAM_METADATA_STATUS),
                    relay_context.trace_id,
                    relay_context.request_id,
                )
                logger.info(
                    "[CACHE-USAGE] upstream usage model=%s input_tokens_details=%s "
                    "prompt_tokens_details=%s top_level_cache_write_tokens=%s "
                    "normalized_cache_read=%d normalized_cache_creation=%d "
                    "trace_id=%s request_id=%s",
                    relay_context.provider_model,
                    raw_usage_accumulator.get("input_tokens_details"),
                    raw_usage_accumulator.get("prompt_tokens_details"),
                    raw_usage_accumulator.get("cache_write_tokens"),
                    usage.cache_read_input_tokens,
                    usage.cache_creation_input_tokens,
                    relay_context.trace_id,
                    relay_context.request_id,
                )

            if raw_usage_accumulator:
                usage.raw_usage = raw_usage_accumulator
            if metadata[STREAM_METADATA_STATUS] == RESPONSE_STATUS_IN_PROGRESS:
                metadata[STREAM_METADATA_STATUS] = RESPONSE_STATUS_COMPLETED

        return LlmStreamResult(
            events=_event_iterator(),
            provider=relay_context.provider.value,
            model=relay_context.provider_model,
            usage=usage,
            metadata=metadata,
        )

    # --------------------------------------------------------------------- helpers
    def _raise_if_error(
        self,
        response: GeneralResponsesHttpResponse,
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
        """根据 HTTP 状态码与 body ``error.type`` / ``error.code`` 构造结构化异常。

        body 内已知非重试 ``error.type`` 覆盖 HTTP 状态码默认（典型场景：5xx
        网关包了一层但 inner 实际是 ``invalid_request_error``）；``upstream_error``
        额外注入 HTTP ``x-request-id`` / ``openai-organization`` header（body 内不含）。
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
            prefix=f"openai responses http error {status_code}",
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
        """SSE ``error`` / ``response.failed`` 事件 → ``ProviderException``。

        通过 ``classify_sse_error`` 给出精确分类：
          * inner ``status_code`` 等整数字段 → HTTP 状态码语义
          * inner ``error.type`` / ``error.code`` 命中已知非重试集合 → 非重试 + 精确码
          * 其他 → 保守 retryable + ``PROVIDER_CALL_FAILED``

        ``upstream_error`` 同样注入 header 追踪字段，便于排查 SSE 中途断流原因。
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
            prefix="openai responses stream error event",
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
