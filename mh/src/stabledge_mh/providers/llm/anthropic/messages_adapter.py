import json
import re
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.models.messages_request import MessagesRequest
from stabledge_mh.domain.models.messages_result import MessagesResult
from stabledge_mh.domain.models.messages_stream_result import MessagesStreamResult
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.providers.base import BaseMessagesAdapter
from stabledge_mh.providers.llm.anthropic.client_factory import AnthropicClientFactory
from stabledge_mh.providers.llm.anthropic.content_normalize import normalize_anthropic_content_blocks
from stabledge_mh.providers.llm.anthropic.thinking_history import (
    ThinkingHistoryReport,
    is_thinking_signature_rejection,
    sanitize_thinking_history,
    strip_thinking_history,
)
from stabledge_mh.providers.llm.cache_breakpoints import add_cache_breakpoints, log_auto_breakpoints
from stabledge_mh.providers.llm.effort_downgrade import downgrade_for_anthropic_sonnet_4_6
from stabledge_mh.providers.llm.gateway_status_codes import CLOUDFLARE_GATEWAY_STATUS_CODES
from stabledge_mh.providers.llm.max_tokens_policy import fit_thinking_budget, required_max_tokens
from stabledge_mh.providers.llm.overload_detection import is_overloaded_error
from stabledge_mh.providers.llm.sampling_policy import (
    SamplingRule,
    enforce_temperature_top_p_exclusivity,
    resolve_sampling,
)
from stabledge_mh.providers.llm.thinking_gating import (
    RESOLUTION_ADAPTIVE,
    RESOLUTION_DISABLED,
    RESOLUTION_ENABLED,
    ThinkingCapability,
    apply_thinking_display,
    apply_thinking_effort,
    gate_thinking,
    normalize_disabled_for_claude,
    normalize_enabled_to_adaptive,
    resolve_anthropic_thinking_display,
    resolve_menu_authoritative_effort,
)
from stabledge_mh.providers.llm.thinking_token_splitter import estimate_thinking_tokens
from stabledge_mh.providers.llm.transport_error_mapping import (
    is_transport_error,
    map_transport_error,
)
from stabledge_mh.providers.llm.upstream_error_text import (
    UpstreamErrorLogContext,
    contains_html_document,
    is_html_error_body,
    sanitize_wrapped_error_text,
    summarize_html_error_body,
)
from stabledge_mh.services.cache_usage import USAGE_KEY_CACHE_CREATION_1H, cache_creation_1h_from_payload
from stabledge_mh.services.length_limit_stop import is_length_limit_stop

logger = get_logger("model_hub.anthropic_messages")


def _log_upstream_thinking(
    *,
    relay_context: RelayContext,
    thinking_for_upstream: Any,
    output_config: Any,
    stream: bool,
) -> None:
    """[THINKING-TRACE] 打印直连 Anthropic 的最终 thinking 负载（gating 后）。

    仅打 thinking / output_config(effort)，不含 messages 与鉴权，便于确认
    thinking 是否被剥离或 effort 是否被降级。
    """
    logger.info(
        "[THINKING-TRACE] upstream messages(anthropic-direct) model=%s stream=%s "
        "thinking=%s output_config=%s trace_id=%s request_id=%s",
        relay_context.provider_model,
        stream,
        thinking_for_upstream,
        output_config,
        relay_context.trace_id,
        relay_context.request_id,
    )


def _with_auto_cache_breakpoints(
    request: MessagesRequest, relay_context: RelayContext, messages: list[dict[str, Any]]
) -> tuple[Any, list[dict[str, Any]] | None, list[dict[str, Any]]]:
    """System, tools and messages to send; wire rule ``auto_cache_breakpoints``."""
    rules = relay_context.wire_rules
    if rules is None or not rules.auto_cache_breakpoints:
        return request.system, request.tools, messages
    ttl = relay_context.auto_cache_ttl
    parts = add_cache_breakpoints(
        system=request.system,
        tools=request.tools,
        messages=messages,
        top_level=request.cache_control,
        ttl=ttl,
    )
    log_auto_breakpoints(
        added=parts.added,
        model=relay_context.model_id,
        ttl=ttl,
        trace_id=relay_context.trace_id,
        request_id=relay_context.request_id,
    )
    return parts.system, parts.tools, parts.messages


def _max_tokens(request: MessagesRequest, relay_context: RelayContext) -> int:
    """Required ``max_tokens``: request value or half window, kept within window - input."""
    return required_max_tokens(
        request.max_tokens,
        relay_context.context_window_tokens,
        relay_context.input_tokens_estimate,
    )


class AnthropicMessagesAdapter(BaseMessagesAdapter):
    def __init__(self, client_factory: AnthropicClientFactory) -> None:
        """
        :param client_factory: builds per-credential Anthropic HTTP clients.
        """
        self._client_factory = client_factory

    async def generate_messages(
        self,
        request: MessagesRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> MessagesResult:
        """
        Call Anthropic Messages (non-stream) and normalize content for the gateway.

        :param request: Claude-shaped domain request from application services.
        :param relay_context: timeout and upstream model metadata.
        :param credential: API key, base URL, and auth style.
        :return: ``MessagesResult`` with normalized assistant blocks.
        :raises NonRetryableProviderException: when the model returns no content blocks.
        """
        thinking_for_upstream, output_config, sampling_rule = _gate_thinking(
            request.thinking, request.reasoning_effort, relay_context
        )
        max_tokens = _max_tokens(request, relay_context)
        thinking_for_upstream = fit_thinking_budget(thinking_for_upstream, max_tokens)
        _log_upstream_thinking(
            relay_context=relay_context,
            thinking_for_upstream=thinking_for_upstream,
            output_config=output_config,
            stream=False,
        )
        temperature, top_p = enforce_temperature_top_p_exclusivity(
            sampling_rule.filter_temperature(request.temperature),
            sampling_rule.filter_top_p(request.top_p),
        )

        client = self._client_factory.create(
            api_key=credential.api_key,
            timeout_seconds=relay_context.timeout_seconds,
            base_url=credential.base_url,
            auth_style=credential.anthropic_api_auth,
            provider=relay_context.provider,
        )
        messages = _prepare_history(request, relay_context, stream=False)
        system, tools, messages = _with_auto_cache_breakpoints(request, relay_context, messages)
        call_kwargs = dict(
            model=relay_context.provider_model,
            system=system,
            tools=tools,
            tool_choice=request.tool_choice,
            thinking=thinking_for_upstream,
            stream=request.stream,
            temperature=temperature,
            top_p=top_p,
            max_tokens=max_tokens,
            stop_sequences=request.stop_sequences,
            metadata=request.metadata,
            cache_control=request.cache_control,
            output_config=output_config,
        )
        try:
            raw = await client.messages_create(messages=messages, **call_kwargs)
        except Exception as exc:
            fallback = _thinking_fallback_messages(exc, messages, relay_context, stream=False)
            if fallback is None:
                raise _map_error(
                    exc, "anthropic messages sdk call failed", relay_context=relay_context
                ) from exc
            try:
                raw = await client.messages_create(messages=fallback, **call_kwargs)
            except Exception as retry_exc:
                raise _map_error(
                    retry_exc, "anthropic messages sdk call failed", relay_context=relay_context
                ) from retry_exc

        _log_upstream_messages_raw_response(
            raw=raw,
            relay_context=relay_context,
            credential=credential,
        )

        content = raw.get("content")
        if not isinstance(content, list):
            content = []
        stop_reason = str(raw.get("stop_reason")) if raw.get("stop_reason") is not None else None
        if not content and stop_reason != "refusal" and not is_length_limit_stop(stop_reason):
            raise NonRetryableProviderException(
                message="anthropic messages contains no content",
                code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
            )
        content = normalize_anthropic_content_blocks(
            [item for item in content if isinstance(item, dict)]
        )

        usage = _extract_usage(raw.get("usage"))
        usage["total_tokens"] = usage["input_tokens"] + usage["output_tokens"]

        if usage["reasoning_tokens"] == 0:
            estimated = estimate_thinking_tokens(content, usage["output_tokens"])
            if estimated > 0:
                usage["reasoning_tokens"] = estimated

        return MessagesResult(
            message_id=str(raw.get("id")) if raw.get("id") is not None else None,
            type=str(raw.get("type") or "message"),
            role=str(raw.get("role") or "assistant"),
            content=content,
            provider=ProviderEnum.ANTHROPIC.value,
            model=str(raw.get("model") or relay_context.provider_model),
            stop_reason=stop_reason,
            stop_sequence=str(raw.get("stop_sequence"))
            if raw.get("stop_sequence") is not None
            else None,
            usage=usage,
            raw_response=raw,
        )

    async def generate_messages_stream(
        self,
        request: MessagesRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> MessagesStreamResult:  # noqa: D401 - imperative is fine for adapter
        """
        Stream Anthropic Messages SSE and track usage/metadata alongside events.

        :param request: Claude-shaped domain request (streaming implied).
        :param relay_context: timeout and upstream model metadata.
        :param credential: API key, base URL, and auth style.
        :return: ``MessagesStreamResult`` yielding JSON strings per event.
        """
        thinking_for_upstream, output_config, sampling_rule = _gate_thinking(
            request.thinking, request.reasoning_effort, relay_context
        )
        max_tokens = _max_tokens(request, relay_context)
        thinking_for_upstream = fit_thinking_budget(thinking_for_upstream, max_tokens)
        _log_upstream_thinking(
            relay_context=relay_context,
            thinking_for_upstream=thinking_for_upstream,
            output_config=output_config,
            stream=True,
        )
        temperature, top_p = enforce_temperature_top_p_exclusivity(
            sampling_rule.filter_temperature(request.temperature),
            sampling_rule.filter_top_p(request.top_p),
        )

        client = self._client_factory.create(
            api_key=credential.api_key,
            timeout_seconds=relay_context.timeout_seconds,
            base_url=credential.base_url,
            auth_style=credential.anthropic_api_auth,
            provider=relay_context.provider,
        )
        messages = _prepare_history(request, relay_context, stream=True)
        system, tools, messages = _with_auto_cache_breakpoints(request, relay_context, messages)
        call_kwargs = dict(
            model=relay_context.provider_model,
            system=system,
            tools=tools,
            tool_choice=request.tool_choice,
            thinking=thinking_for_upstream,
            stream=request.stream,
            temperature=temperature,
            top_p=top_p,
            max_tokens=max_tokens,
            stop_sequences=request.stop_sequences,
            metadata=request.metadata,
            cache_control=request.cache_control,
            output_config=output_config,
        )
        try:
            primary_events = await client.messages_stream_generate(messages=messages, **call_kwargs)
        except Exception as exc:
            raise _map_error(
                exc, "anthropic messages stream call failed", relay_context=relay_context
            ) from exc

        async def _open_fallback_stream(exc: Exception):
            """Reopen the upstream stream without reasoning blocks, or ``None``."""
            fallback = _thinking_fallback_messages(exc, messages, relay_context, stream=True)
            if fallback is None:
                return None
            return await client.messages_stream_generate(messages=fallback, **call_kwargs)

        async def _upstream_events():
            """Yield upstream events, retrying once if the replayed thinking history is refused.

            The streaming client only issues the HTTP request on the first
            ``__anext__`` and raises the 4xx body before yielding anything, so
            the fallback is decided before a single frame reaches the client.
            """
            events = primary_events
            try:
                first = await anext(events)
            except StopAsyncIteration:
                return
            except Exception as exc:
                events = await _open_fallback_stream(exc)
                if events is None:
                    if _is_gateway_or_html_status_error(exc):
                        # 懒触发的 HTTP 错误携带原始 body；CDN 52x / HTML 错误页在此分类
                        # 为 retryable 并收敛文案，避免整页 HTML 进入下游 SSE error 帧。
                        # 其余（JSON 4xx / 传输错误）保持原样透传，保留供应商原生 error.type。
                        raise _map_error(
                            exc,
                            "anthropic messages stream call failed",
                            relay_context=relay_context,
                        ) from exc
                    raise
                try:
                    first = await anext(events)
                except StopAsyncIteration:
                    return
            yield first
            async for event in events:
                yield event

        upstream_events = _upstream_events()

        usage: dict[str, int] = {
            "input_tokens": 0,
            "output_tokens": 0,
            "total_tokens": 0,
            "reasoning_tokens": 0,
            "cache_creation_input_tokens": 0,
            "cache_read_input_tokens": 0,
        }
        metadata: dict[str, Any] = {
            "message_id": None,
            "status": "in_progress",
            "stop_reason": None,
        }

        async def _iterate_events():
            """
            Merge ``message_start`` / ``message_delta`` usage into accumulators, yield JSON.

            :return: async generator of JSON-encoded stream events.
            """
            async for event in upstream_events:
                event_type = str(event.get("type", ""))
                if event_type == "message_start":
                    message = event.get("message")
                    if isinstance(message, dict):
                        if message.get("id") is not None:
                            metadata["message_id"] = str(message.get("id"))
                        _merge_usage(usage, message.get("usage"))
                elif event_type == "message_delta":
                    delta = event.get("delta")
                    if isinstance(delta, dict):
                        if delta.get("stop_reason") is not None:
                            metadata["stop_reason"] = str(delta.get("stop_reason"))
                            metadata["status"] = "completed"
                    _merge_usage(usage, event.get("usage"))
                elif event_type == "message_stop":
                    metadata["status"] = "completed"

                yield json.dumps(event, ensure_ascii=False)

            if usage["total_tokens"] == 0:
                usage["total_tokens"] = usage["input_tokens"] + usage["output_tokens"]
            if metadata["status"] == "in_progress":
                metadata["status"] = "completed"

        return MessagesStreamResult(
            events=_iterate_events(),
            provider=ProviderEnum.ANTHROPIC.value,
            model=relay_context.provider_model,
            usage=usage,
            metadata=metadata,
        )


def _prepare_history(
    request: MessagesRequest,
    relay_context: RelayContext,
    *,
    stream: bool,
) -> list[dict[str, Any]]:
    """Drop reasoning blocks Anthropic cannot replay (see ``thinking_history``)."""
    messages, report = sanitize_thinking_history(request.messages)
    if report.changed:
        _log_thinking_history_rewrite(report, relay_context, stream=stream)
    return messages


def _log_thinking_history_rewrite(
    report: ThinkingHistoryReport,
    relay_context: RelayContext,
    *,
    stream: bool,
) -> None:
    logger.warning(
        "[THINKING-TRACE] thinking history sanitized for anthropic model=%s stream=%s "
        "dropped_unsigned_blocks=%d dropped_misplaced_blocks=%d "
        "dropped_empty_messages=%d trace_id=%s request_id=%s",
        relay_context.provider_model,
        stream,
        report.dropped_unsigned_blocks,
        report.dropped_misplaced_blocks,
        report.dropped_empty_messages,
        relay_context.trace_id,
        relay_context.request_id,
    )


def _thinking_fallback_messages(
    exc: Exception,
    messages: list[dict[str, Any]],
    relay_context: RelayContext,
    *,
    stream: bool,
) -> list[dict[str, Any]] | None:
    """Return a reasoning-free history when Anthropic rejected a replayed signature.

    ``None`` means the failure is unrelated (or nothing is left to strip) and
    the caller must propagate the original exception.
    """
    if getattr(exc, "status_code", None) != 400:
        return None
    detail = _exception_detail(exc)
    if not is_thinking_signature_rejection(detail):
        return None
    stripped = strip_thinking_history(messages)
    if stripped == messages:
        return None
    logger.warning(
        "[THINKING-TRACE] anthropic rejected replayed thinking signature; retrying without "
        "reasoning blocks model=%s stream=%s trace_id=%s request_id=%s upstream_error=%.500s",
        relay_context.provider_model,
        stream,
        relay_context.trace_id,
        relay_context.request_id,
        detail,
    )
    return stripped


def _gate_thinking(
    thinking: object,
    reasoning_effort: str | None,
    relay_context: RelayContext,
) -> tuple[dict[str, Any] | None, dict[str, Any] | None, SamplingRule]:
    """Run the model-level thinking capability gate before SDK call.

    The selected ``thinking_efforts`` option supplies the effort tier
    used by Anthropic's ``output_config.effort`` field when the gating
    decision lands on ``adaptive``. When no effort surface is
    configured, the upstream sees no ``output_config`` injection.

    Manual ``enabled`` thinking is rewritten to ``adaptive`` (deprecated
    on Claude 4.6, rejected with 400 on Opus 4.7+). The returned
    :class:`SamplingRule` tells the caller which sampling parameters to
    strip given the model's ``sampling_policy`` and the resolved
    thinking state.

    :return: ``(thinking_payload, output_config, sampling_rule)`` — the
        first two may be ``None`` when no thinking field should be sent
        upstream.
    """
    _validate_opus_5_disabled_effort(thinking, reasoning_effort, relay_context)
    applied = apply_thinking_effort(
        thinking,
        reasoning_effort,
        relay_context.thinking_efforts,
        relay_context.provider,
    )
    capability = ThinkingCapability.from_relay_context(relay_context)
    decision = gate_thinking(
        applied.thinking,
        capability,
        provider_label="anthropic",
    )
    decision = normalize_enabled_to_adaptive(decision, relay_context.provider)
    decision = normalize_disabled_for_claude(
        decision, relay_context.provider, relay_context.provider_model
    )
    thinking_active = decision.resolution in (RESOLUTION_ADAPTIVE, RESOLUTION_ENABLED)
    output_config: dict[str, Any] | None = None
    opus_5_default_thinking = (
        str(relay_context.provider_model).strip().lower() == "claude-opus-5"
        and decision.resolution != RESOLUTION_DISABLED
    )
    if (
        decision.resolution == RESOLUTION_ADAPTIVE or opus_5_default_thinking
    ) and applied.reasoning_effort:
        effort = resolve_menu_authoritative_effort(applied, downgrade_for_anthropic_sonnet_4_6)
        if effort:
            output_config = {"effort": effort}
    sampling_rule = resolve_sampling(relay_context.sampling_policy, thinking_active=thinking_active)
    thinking_payload = decision.thinking_payload
    if thinking_active:
        display = resolve_anthropic_thinking_display(relay_context.thinking_display)
        thinking_payload = apply_thinking_display(thinking_payload, display)
    return thinking_payload, output_config, sampling_rule


def _validate_opus_5_disabled_effort(
    thinking: object,
    reasoning_effort: str | None,
    relay_context: RelayContext,
) -> None:
    """Reject the Opus 5 disabled-thinking combination forbidden upstream."""

    if str(relay_context.provider_model).strip().lower() != "claude-opus-5":
        return
    if not isinstance(thinking, dict):
        return
    if str(thinking.get("type") or "").strip().lower() != "disabled":
        return
    effort = str(reasoning_effort or "").strip().lower()
    if effort not in {"xhigh", "max"}:
        return
    raise NonRetryableProviderException(
        message=(
            "claude-opus-5 cannot disable thinking when reasoning_effort "
            f"is {effort}; use high or below, or keep thinking enabled"
        ),
        code=ErrorCodeEnum.VALIDATION_ERROR,
        status_code=400,
    )


def _log_upstream_messages_raw_response(
    *,
    raw: dict[str, Any],
    relay_context: RelayContext,
    credential: ProviderCredential,
) -> None:
    """Emit the upstream JSON body for debugging non-stream Messages calls."""

    try:
        body = json.dumps(raw, ensure_ascii=False, default=str)
    except (TypeError, ValueError):
        body = str(raw)
    logger.info(
        "upstream anthropic messages raw_response trace_id=%s request_id=%s "
        "model_id=%s provider_model=%s key_id=%s body=%s",
        relay_context.trace_id,
        relay_context.request_id,
        relay_context.model_id,
        relay_context.provider_model,
        credential.key_id,
        body,
    )


def _extract_usage(usage_payload: object) -> dict[str, int]:
    """
    Build a zeroed usage dict then merge Anthropic ``usage`` fields when present.

    :param usage_payload: ``usage`` object from a Messages response or stream event.
    :return: token counters including cache-related fields when available.
    """
    usage: dict[str, int] = {
        "input_tokens": 0,
        "output_tokens": 0,
        "total_tokens": 0,
        "reasoning_tokens": 0,
        "cache_creation_input_tokens": 0,
        "cache_read_input_tokens": 0,
    }
    _merge_usage(usage, usage_payload)
    return usage


def _merge_usage(usage: dict[str, int], usage_payload: object) -> None:
    """
    In-place merge of Anthropic usage counters (streaming or final message).

    :param usage: mutable accumulator for token fields.
    :param usage_payload: dict-like usage fragment from Anthropic JSON.
    """
    if not isinstance(usage_payload, dict):
        return
    usage["input_tokens"] = int(usage_payload.get("input_tokens", usage["input_tokens"]))
    usage["output_tokens"] = int(usage_payload.get("output_tokens", usage["output_tokens"]))
    usage["cache_creation_input_tokens"] = int(
        usage_payload.get("cache_creation_input_tokens", usage["cache_creation_input_tokens"])
    )
    usage["cache_read_input_tokens"] = int(
        usage_payload.get("cache_read_input_tokens", usage["cache_read_input_tokens"])
    )
    # Keep the 1h part of the cache write only when the upstream split it.
    one_hour = cache_creation_1h_from_payload(usage_payload)
    if one_hour is not None:
        usage[USAGE_KEY_CACHE_CREATION_1H] = one_hour
    usage["reasoning_tokens"] = _first_token_alias(
        usage_payload, fallback=usage["reasoning_tokens"]
    )
    usage["total_tokens"] = int(
        usage_payload.get("total_tokens", usage["input_tokens"] + usage["output_tokens"])
    )


def _first_token_alias(usage_payload: dict[str, Any], *, fallback: int) -> int:
    for key in ("reasoning_tokens", "thinking_tokens", "thoughts_tokens"):
        value = usage_payload.get(key)
        if value is None:
            continue
        try:
            return int(value)
        except (TypeError, ValueError):
            return fallback
    return fallback


def _is_gateway_or_html_status_error(exc: Exception) -> bool:
    """Lazy stream HTTP error that is a CDN 52x or carries an HTML error page."""
    if is_transport_error(exc):
        return False
    status_code = getattr(exc, "status_code", None)
    if not isinstance(status_code, int):
        return False
    return status_code in CLOUDFLARE_GATEWAY_STATUS_CODES or contains_html_document(str(exc))


def _map_error(
    exc: Exception,
    fallback_message: str,
    *,
    relay_context: RelayContext | None = None,
) -> Exception:
    """
    Map HTTP status codes from Anthropic SDK/httpx errors to retryable exceptions.

    :param exc: underlying failure from SDK or streaming client.
    :param fallback_message: prefix describing which operation failed.
    :param relay_context: trace / request ids for the diagnostic log of HTML / long bodies.
    :return: ``RetryableProviderException`` or ``NonRetryableProviderException``.
    """
    if is_transport_error(exc):
        # 连接超时 / 拒绝 / 中途断开：拿不到上游 body，按传输层分类给精确码。
        return map_transport_error(exc, operation=fallback_message, provider="anthropic")
    status_code = getattr(exc, "status_code", None)
    detail = _exception_detail(exc)
    # 分类仍基于原文 ``detail``；面向用户的 message 里 HTML 错误页收敛为短文案、
    # 超长文本截断到 2000 字符，原文带 trace_id / request_id 写日志。
    display_detail = sanitize_wrapped_error_text(
        detail,
        status_code=status_code if isinstance(status_code, int) else None,
        max_chars=_UPSTREAM_BODY_MAX_CHARS,
        log_context=UpstreamErrorLogContext.from_relay_context(relay_context),
    )
    message = f"{fallback_message}: {display_detail}"
    upstream_error = _upstream_error_payload(status_code, detail)
    error_type = upstream_error.get("error_type")
    error_message = upstream_error.get("error_message")
    if _is_provider_plan_unavailable(detail):
        return RetryableProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            upstream_error=upstream_error,
        )
    if status_code == 529 or is_overloaded_error(
        error_type if isinstance(error_type, str) else None,
        error_message if isinstance(error_message, str) else None,
    ):
        return RetryableProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_OVERLOADED,
            upstream_error=upstream_error,
        )
    if status_code == 429:
        return RetryableProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_RATE_LIMITED,
            status_code=429,
            upstream_error=upstream_error,
        )
    if status_code == 401:
        return RetryableProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            upstream_error=upstream_error,
        )
    if status_code == 403:
        return RetryableProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_AUTH_FAILED,
            status_code=403,
            upstream_error=upstream_error,
        )
    if status_code == 404:
        # P-012: not_found_error covers any missing resource, the path included;
        # the upstream message (kept below) says which.
        return NonRetryableProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            status_code=404,
            upstream_error=upstream_error,
        )
    if status_code == 400 and _is_tool_history_error(error_message or detail):
        # 上游明确指出 tool_use / tool_result 配对破损：这是请求体构造问题，
        # 用独立错误码让客户端区分于其他 400。
        return NonRetryableProviderException(
            message=message,
            code=ErrorCodeEnum.INVALID_TOOL_HISTORY,
            status_code=400,
            upstream_error=upstream_error,
        )
    if isinstance(status_code, int) and status_code in {
        400,
        408,
        409,
        422,
    }:
        return NonRetryableProviderException(
            message=message,
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
            status_code=status_code,
            upstream_error=upstream_error,
        )
    return RetryableProviderException(
        message=message,
        code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
        status_code=status_code if isinstance(status_code, int) else None,
        upstream_error=upstream_error,
    )


_UPSTREAM_BODY_MAX_CHARS = 2000
_TOOL_HISTORY_ERROR_PATTERN = re.compile(
    r"(tool_use.*tool_result|tool_result.*tool_use|"
    r"unexpected `?tool_use_id`?|"
    r"must be a response to a preceding message with 'tool_calls')",
    re.IGNORECASE | re.DOTALL,
)


def _is_tool_history_error(text: str | None) -> bool:
    """上游 400 文案是否描述 tool_use / tool_result 配对破损。"""
    return bool(text) and _TOOL_HISTORY_ERROR_PATTERN.search(text) is not None


def _upstream_error_payload(status_code: Any, detail: str) -> dict[str, Any]:
    """从 ``_raise_for_status_with_body`` 拼出的文本中还原结构化上游错误。

    文本形如 ``<Response [400 Bad Request]>: {"type":"error","error":{...}}``；
    JSON 解析失败时保留截断后的原文，保证排查时至少能看到供应商原话。
    """
    payload: dict[str, Any] = {"provider": "anthropic"}
    if isinstance(status_code, int):
        payload["status_code"] = status_code
    brace = detail.find("{")
    body_text = detail[brace:] if brace >= 0 else ""
    parsed: Any = None
    if body_text:
        try:
            parsed = json.loads(body_text)
        except (json.JSONDecodeError, ValueError):
            parsed = None
    if isinstance(parsed, dict):
        inner = parsed.get("error")
        if isinstance(inner, dict):
            if isinstance(inner.get("type"), str):
                payload["error_type"] = inner["type"]
            if isinstance(inner.get("message"), str):
                inner_message = inner["message"]
                payload["error_message"] = (
                    summarize_html_error_body(inner_message, _int_or_none(status_code))
                    if is_html_error_body(inner_message) or contains_html_document(inner_message)
                    else inner_message[:_UPSTREAM_BODY_MAX_CHARS]
                )
        if isinstance(parsed.get("request_id"), str):
            payload["request_id"] = parsed["request_id"]
        payload["body"] = (
            summarize_html_error_body(body_text, _int_or_none(status_code))
            if contains_html_document(body_text)
            else body_text[:_UPSTREAM_BODY_MAX_CHARS]
        )
    elif detail:
        # HTML 错误页只保留短文案（原文已由 ``_map_error`` 写入日志）。
        payload["body"] = (
            summarize_html_error_body(detail, _int_or_none(status_code))
            if contains_html_document(detail)
            else detail[:_UPSTREAM_BODY_MAX_CHARS]
        )
    return payload


def _int_or_none(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _exception_detail(exc: Exception) -> str:
    """Return a useful provider error detail even for exceptions with empty str()."""
    detail = str(exc).strip()
    if detail:
        return detail
    cause = getattr(exc, "__cause__", None)
    if isinstance(cause, Exception) and str(cause).strip():
        return f"{exc.__class__.__name__}: {cause}"
    return exc.__class__.__name__


def _is_provider_plan_unavailable(message: str) -> bool:
    """
    Detect upstream billing-plan failures that are not real rate limits.

    Some Anthropic-compatible vendors return HTTP 429 for expired plans. Treat
    these as unavailable credentials so failover can try another key and the
    gateway returns a clearer provider-key error when no key can serve traffic.
    """
    normalized = message.lower()
    return (
        '"code":"1309"' in normalized
        or '"code": "1309"' in normalized
        or "套餐已到期" in message
        or "plan套餐已到期" in normalized
    )
