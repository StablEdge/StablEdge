import asyncio
import json as _json
from collections.abc import Coroutine
from dataclasses import replace
from enum import StrEnum
from typing import Any, AsyncIterator, Protocol, TypeVar

import httpx

from stabledge_mh.application.commands.messages_create_command import MessagesCreateCommand
from stabledge_mh.application.converters.anthropic_to_openai_request import (
    ResponsesEffortMenu,
    anthropic_messages_to_openai_responses_request,
)
from stabledge_mh.application.converters.openai_to_claude_responses import (
    result_openai_to_claude,
    stream_openai_to_claude,
)
from stabledge_mh.application.max_tokens_retry import (
    LEARNED_OUTPUT_LIMITS,
    KeyAttemptQueue,
    MaxTokensRetryReason,
    estimate_input_tokens,
    max_tokens_retry,
)
from stabledge_mh.application.pricing_context_payloads import messages_context_payload
from stabledge_mh.application.services.context_length_failover import (
    context_length_exceeded_exception,
    rewrite_context_length_error_event,
)
from stabledge_mh.application.services.messages_mcp_capabilities import supports_messages_mcp
from stabledge_mh.application.services.messages_mcp_tool_orchestration_service import (
    MessagesMcpToolOrchestrationService,
)
from stabledge_mh.application.services.messages_stream_prefirst_retry import (
    PrefirstRetryLogContext,
    PrefirstRetryPolicy,
    PrefirstRetryState,
    StreamAttempt,
    UnifiedStreamDispatch,
    iter_with_prefirst_retry,
    quota_failover_candidates,
    retry_candidates,
)
from stabledge_mh.application.services.messages_tool_history_validation import validate_tool_history
from stabledge_mh.application.services.messages_via_general_completions import (
    create_via_general_completions,
    stream_via_general_completions,
)
from stabledge_mh.application.services.model_callability_application_service import (
    ModelCallabilityService,
)
from stabledge_mh.application.services.stream_heartbeat import HEARTBEAT, iter_with_heartbeat
from stabledge_mh.application.services.stream_truncation import (
    PRICING_RESPONSE_KEY_RECONCILIATION,
    annotate_truncated_usage,
    mark_pre_first_content_disconnect,
    output_chars_of_event,
    usage_reconciliation,
)
from stabledge_mh.application.services.stream_usage_rewriter import rewrite_sse_usage
from stabledge_mh.application.services.text_usage_billing import (
    USAGE_EXTRA_KEY_ERROR_CODE,
    USAGE_EXTRA_KEY_OUTCOME,
    USAGE_OUTCOME_FAILED,
    apply_pre_first_content_waiver,
    build_pricing_response,
    capture_billing_at_utc,
    ensure_text_model_billable,
    record_failed_attempt_usage,
    record_text_usage,
    zero_user_side_billing,
)
from stabledge_mh.application.services.upstream_quota_failover import (
    exhausted_failover_exception,
    record_quota_exhausted,
)
from stabledge_mh.config.constants import (
    CONTEXT_LENGTH_KEY_CONTEXT_WINDOW_TOKENS,
    CONTEXT_LENGTH_KEY_ORIGINAL_ERROR_CODE,
    CONTEXT_LENGTH_KEY_UPSTREAM_CONTEXT_WINDOW_TOKENS,
    ENDPOINT_RESPONSES,
    MAX_TOKENS_RETRIES_PER_CALL,
    MODEL_HUB_STREAM_HEARTBEAT_SECONDS,
    STREAM_ERROR_KEY_ATTEMPTS,
    STREAM_ERROR_KEY_INTERNAL_RETRIED,
    STREAM_ERROR_TYPE_PROVIDER,
    STREAM_ERROR_TYPE_TIMEOUT,
    STREAM_ERROR_TYPE_UPSTREAM_DISCONNECT,
    STREAM_EVENT_TYPE_ERROR,
    STREAM_EVENT_TYPE_MESSAGE_STOP,
    STREAM_EVENT_TYPE_PING,
    STREAM_NO_TERMINAL_EVENT_MESSAGE,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import (
    MESSAGES_PROVIDERS,
    OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS,
    ProviderEnum,
)
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.exceptions.retryable import (
    ContextLengthExceededException,
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.messages_request import MessagesRequest
from stabledge_mh.domain.models.messages_result import MessagesResult
from stabledge_mh.domain.models.openai_responses_request import OpenAIResponsesRequest
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.infra.logging.hop_timing import current_hop_timer, mark_hop
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.providers.llm.anthropic.client_factory import _resolve_anthropic_messages_post_url
from stabledge_mh.providers.llm.deepseek.client_factory import _resolve_deepseek_chat_completions_url
from stabledge_mh.providers.llm.max_tokens_policy import clip_to_context, required_max_tokens
from stabledge_mh.providers.llm.minimax.client_factory import resolve_messages_post_url
from stabledge_mh.providers.llm.moonshot.client_factory import _resolve_moonshot_chat_completions_url
from stabledge_mh.providers.llm.openai.client_factory import _resolve_responses_url
from stabledge_mh.providers.llm.provider_runtime_catalog import lookup_active
from stabledge_mh.providers.llm.qwen.client_factory import _resolve_qwen_chat_completions_url
from stabledge_mh.providers.llm.runtime_adapter_channels import RuntimeAdapterChannel
from stabledge_mh.providers.llm.thinking_gating import (
    ThinkingCapability,
    coerce_forbidden_disabled_thinking,
)
from stabledge_mh.providers.llm.transport_error_mapping import map_transport_error
from stabledge_mh.providers.llm.upstream_error_text import log_with_upstream_detail
from stabledge_mh.providers.llm.versioned_base_url import API_V3_SEGMENT, url_under_version
from stabledge_mh.providers.llm.zai.client_factory import _resolve_zai_chat_completions_url
from stabledge_mh.repo.api_pool_repository import ApiPoolRepository
from stabledge_mh.repo.usage_billing_record_repository import UsageBillingRecordRepository
from stabledge_mh.services.api_key_selector import ApiKeySelector
from stabledge_mh.services.cache_capability import (
    resolve_cache_capability,
    resolve_model_cache_capability,
)
from stabledge_mh.services.cache_markers import count_cache_control_markers
from stabledge_mh.services.credential_resolver import CredentialResolver
from stabledge_mh.services.dedicated_access_guard import DedicatedAccessGuard
from stabledge_mh.services.length_limit_stop import (
    normalize_messages_stop_frame,
    to_messages_stop_reason,
)
from stabledge_mh.services.model_registry_service import ModelRegistryService, RegisteredModel
from stabledge_mh.services.prompt_cache_policy import (
    DEFAULT_PROMPT_CACHE_TTL,
    allowed_prompt_cache_ttls,
    downgrade_cache_ttls,
    downgrade_marker,
)
from stabledge_mh.services.prompt_cache_scope import (
    PoolPromptCacheScopeResolver,
    PromptCacheScopeResolver,
)
from stabledge_mh.services.provider_adapter_router import ProviderAdapterRouter
from stabledge_mh.services.provider_endpoint_url_resolver import credential_for_endpoint
from stabledge_mh.services.text_pricing_calculator import TextPricingCalculator, TextPricingComputation
from stabledge_mh.services.text_pricing_keys import STREAM_EVENT_TYPE_PRICING
from stabledge_mh.services.upstream_attempt_limits import limit_key_attempts
from stabledge_mh.services.usage_wire_format import messages_input_tokens_include_cache

logger = get_logger("model_hub.messages")

_TYPE_KEY = "type"

# Heartbeat frame injected to DAB during upstream silence so each downstream
# read watchdog stays fed and the desktop UI keeps its loading state. Built once
# since it carries no per-request data.
_PING_SSE_FRAME = (
    f"data: {_json.dumps({_TYPE_KEY: STREAM_EVENT_TYPE_PING}, ensure_ascii=False)}\n\n"
)

_ERROR_KEY = "error"

# 终止事件快速预筛子串（与 stream_truncation 的做法一致）：绝大多数帧无需
# json 解码即可跳过，命中子串后再做精确解码确认，避免逐帧解析开销。
_MESSAGE_STOP_MARKER = f'"{STREAM_EVENT_TYPE_MESSAGE_STOP}"'
_MESSAGE_DELTA_TYPE = "message_delta"
_MESSAGE_DELTA_MARKER = f'"{_MESSAGE_DELTA_TYPE}"'


def _has_disallowed_cache_ttl(command: MessagesCreateCommand, allowed: frozenset[str]) -> bool:
    """Cheap pre-check so the pool is read only when a non-default ``ttl`` is present."""
    _, block_count = downgrade_cache_ttls([command.system, command.messages], allowed=allowed)
    _, top_level_count = downgrade_marker(command.cache_control, allowed=allowed)
    return bool(block_count or top_level_count)


def _is_message_delta_event(payload_json: str) -> bool:
    """True for a ``message_delta`` frame (substring pre-check, then decode).

    A complete Messages turn always sends ``message_delta`` (stop reason and
    final usage) before ``message_stop``; a ``message_stop`` with no
    ``message_delta`` before it means the upstream cut the turn short (P-042).
    """
    if _MESSAGE_DELTA_MARKER not in payload_json:
        return False
    try:
        obj = _json.loads(payload_json)
    except (_json.JSONDecodeError, TypeError):
        return False
    return isinstance(obj, dict) and obj.get(_TYPE_KEY) == _MESSAGE_DELTA_TYPE


def _is_message_stop_event(payload_json: str) -> bool:
    """精确判断一帧是否是 ``message_stop`` 终止事件（先子串预筛后解码）。"""
    if _MESSAGE_STOP_MARKER not in payload_json:
        return False
    try:
        obj = _json.loads(payload_json)
    except (_json.JSONDecodeError, TypeError):
        return False
    return isinstance(obj, dict) and obj.get(_TYPE_KEY) == STREAM_EVENT_TYPE_MESSAGE_STOP


_ERROR_EVENT_MARKER = f'"{STREAM_EVENT_TYPE_ERROR}"'
# Usage-row error code of a turn the upstream ended with a forwarded error event.
_UPSTREAM_ERROR_EVENT_CODE = "UPSTREAM_ERROR_EVENT"


def _is_error_event(payload_json: str) -> bool:
    """Whether a frame is an ``error`` event (the upstream ended the turn with an error).

    Such a frame is terminal: no extra ``upstream_disconnect`` frame follows it.
    """
    if _ERROR_EVENT_MARKER not in payload_json:
        return False
    try:
        obj = _json.loads(payload_json)
    except (_json.JSONDecodeError, TypeError):
        return False
    return isinstance(obj, dict) and obj.get(_TYPE_KEY) == STREAM_EVENT_TYPE_ERROR


# ``upstream_error`` keys of an overflow that the stream error frame repeats.
_CONTEXT_WINDOW_FRAME_KEYS: tuple[str, ...] = (
    CONTEXT_LENGTH_KEY_CONTEXT_WINDOW_TOKENS,
    CONTEXT_LENGTH_KEY_UPSTREAM_CONTEXT_WINDOW_TOKENS,
)


def _stream_error_frame(
    error_type: str,
    message: str,
    *,
    code: str | None = None,
    retryable: bool | None = None,
    status_code: int | None = None,
    retry_state: PrefirstRetryState | None = None,
    original_error_code: str | None = None,
    context_windows: dict[str, int] | None = None,
) -> str:
    """Anthropic-shaped mid-stream error frame so DAB's SSE_EVENT_ERROR path
    raises a classifiable StreamError instead of seeing a bare connection close.

    Besides the provider-native ``error.type`` marker, the frame carries the
    gateway's stable ``code`` (``ErrorCodeEnum`` value), ``retryable`` verdict and
    upstream ``status_code`` when known. DAB's ``_stream_error_fields`` reads
    ``error.code`` / ``error.retryable`` / ``error.status_code`` first, so the
    envelope it forwards to the desktop no longer has to infer retryability
    from the lower-case marker alone.

    Retryable frames relayed from a unified stream also carry
    ``internal_retried`` / ``attempts`` so DAB knows whether model-hub already
    performed its transparent pre-first-event retry.
    """
    error: dict[str, Any] = {_TYPE_KEY: error_type, "message": message}
    if code:
        error["code"] = code
    if retryable is not None:
        error["retryable"] = retryable
    if status_code is not None:
        error["status_code"] = status_code
    if original_error_code:
        error[CONTEXT_LENGTH_KEY_ORIGINAL_ERROR_CODE] = original_error_code
    if context_windows:
        error.update(context_windows)
    if retryable is True and retry_state is not None:
        error[STREAM_ERROR_KEY_INTERNAL_RETRIED] = retry_state.internal_retried
        error[STREAM_ERROR_KEY_ATTEMPTS] = retry_state.attempts
    payload = {_TYPE_KEY: STREAM_EVENT_TYPE_ERROR, _ERROR_KEY: error}
    return f"data: {_json.dumps(payload, ensure_ascii=False)}\n\n"


def _stream_error_frame_for_exception(
    exc: Exception, *, retry_state: PrefirstRetryState | None = None
) -> str:
    """Build the mid-stream error frame for an arbitrary provider failure."""
    error_type, error_message = _provider_stream_error_details(exc)
    raw_code = getattr(exc, "code", None)
    code = raw_code.value if isinstance(raw_code, ErrorCodeEnum) else raw_code
    retryable: bool | None
    if isinstance(exc, RetryableProviderException):
        retryable = True
    elif isinstance(exc, (NonRetryableProviderException, ValidationException)):
        retryable = False
    else:
        retryable = None
    # Exhausted-quota exits answer 503 to callers but keep the upstream status
    # (e.g. 402) on the frame, which is what DAB logs and displays.
    raw_status = getattr(exc, "upstream_status_code", None)
    if not isinstance(raw_status, int):
        raw_status = getattr(exc, "status_code", None)
    status_code = raw_status if isinstance(raw_status, int) else None
    # A context overflow names the upstream's own code next to the gateway's.
    original_error_code: str | None = None
    context_windows: dict[str, int] = {}
    if isinstance(exc, ContextLengthExceededException) and isinstance(exc.upstream_error, dict):
        raw_original = exc.upstream_error.get(CONTEXT_LENGTH_KEY_ORIGINAL_ERROR_CODE)
        original_error_code = raw_original if isinstance(raw_original, str) else None
        # The window keys of the overflow ride on the frame too.
        for key in _CONTEXT_WINDOW_FRAME_KEYS:
            value = exc.upstream_error.get(key)
            if isinstance(value, int) and not isinstance(value, bool) and value > 0:
                context_windows[key] = value
    return _stream_error_frame(
        error_type,
        error_message,
        code=str(code) if isinstance(code, str) and code else None,
        retryable=retryable,
        status_code=status_code,
        retry_state=retry_state,
        original_error_code=original_error_code,
        context_windows=context_windows,
    )


_T = TypeVar("_T")


async def _run_outside_cancel_scope(
    coro: Coroutine[Any, Any, _T],
    *,
    description: str,
) -> _T:
    """Run ``coro`` in a detached task so request cancellation cannot abort it midway.

    Used for terminal DB writes (usage / billing) inside streaming generators.
    If the caller is cancelled while waiting, the ``CancelledError`` is
    re-raised to the caller after the detached task has been left running;
    its outcome is logged from a done-callback instead of being lost.
    """
    task = asyncio.create_task(coro)
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:

        def _report(done: asyncio.Task[_T]) -> None:
            if done.cancelled():
                logger.warning("detached finalizer cancelled: %s", description)
                return
            error = done.exception()
            if error is not None:
                logger.error(
                    "detached finalizer failed: %s err_type=%s err=%s",
                    description,
                    type(error).__name__,
                    error,
                )

        if task.done():
            _report(task)
        else:
            task.add_done_callback(_report)
        raise


def _as_retryable_provider_exception(
    exc: RetryableProviderException | httpx.HTTPError,
    *,
    provider: str,
    operation: str,
) -> RetryableProviderException:
    """Normalise a raw ``httpx`` transport failure into a retryable provider error.

    Adapters are expected to map transport errors themselves, but a missed
    ``except httpx.HTTPError`` in any single adapter must never turn into a
    500 ``INTERNAL_ERROR`` at the API boundary (2026-09-10 incident). The
    application layer therefore performs the mapping as a safety net and keeps
    key failover working for connection-level failures.
    """
    if isinstance(exc, RetryableProviderException):
        return exc
    mapped = map_transport_error(exc, operation=operation, provider=provider)
    logger.warning(
        "provider transport error mapped at application layer provider=%s code=%s exception=%s.%s",
        provider,
        mapped.code,
        type(exc).__module__,
        type(exc).__name__,
    )
    return mapped


def _provider_stream_error_details(exc: Exception) -> tuple[str, str]:
    """Extract a provider-native Anthropic error, with a stable fallback."""
    exc_code = str(getattr(exc, "code", ""))
    if exc_code in _GATEWAY_OWNED_STREAM_ERROR_TYPE_CODES:
        # The upstream-native type is misleading for these codes (an exhausted
        # quota often arrives as ``permission_error``), so the gateway marker
        # wins; the upstream message is kept.
        own_message = getattr(exc, "message", None)
        own_text = own_message if isinstance(own_message, str) and own_message else str(exc)
        return _ERROR_CODE_TO_STREAM_ERROR_TYPE[exc_code], own_text
    candidates: list[object] = [getattr(exc, "upstream_error", None)]
    try:
        candidates.append(_json.loads(str(exc)))
    except (_json.JSONDecodeError, TypeError):
        pass

    for candidate in candidates:
        if not isinstance(candidate, dict):
            continue
        detail = candidate.get("detail")
        if isinstance(detail, dict):
            candidate = detail
        error = candidate.get(_ERROR_KEY)
        if isinstance(error, dict):
            candidate = error
        error_type = candidate.get(_TYPE_KEY)
        message = candidate.get("message")
        if isinstance(error_type, str) and isinstance(message, str):
            return error_type, message

    message = getattr(exc, "message", None)
    text = message if isinstance(message, str) and message else str(exc)
    # 传输层 / 过载精确码没有供应商原生 error.type，投影到下游重试守卫已识别的
    # 稳定 marker（timeout_error / upstream_disconnect / overloaded_error）。
    mapped_type = _ERROR_CODE_TO_STREAM_ERROR_TYPE.get(str(getattr(exc, "code", "")))
    if mapped_type is not None:
        return mapped_type, text
    return STREAM_ERROR_TYPE_PROVIDER, text


_ERROR_CODE_TO_STREAM_ERROR_TYPE: dict[str, str] = {
    ErrorCodeEnum.PROVIDER_CONNECT_TIMEOUT.value: STREAM_ERROR_TYPE_TIMEOUT,
    ErrorCodeEnum.PROVIDER_READ_TIMEOUT.value: STREAM_ERROR_TYPE_TIMEOUT,
    ErrorCodeEnum.PROVIDER_CONNECTION_FAILED.value: STREAM_ERROR_TYPE_UPSTREAM_DISCONNECT,
    ErrorCodeEnum.PROVIDER_UPSTREAM_DISCONNECTED.value: STREAM_ERROR_TYPE_UPSTREAM_DISCONNECT,
    ErrorCodeEnum.PROVIDER_OVERLOADED.value: "overloaded_error",
    # Generic, non-retry marker: DAB decides from ``error.code`` /
    # ``error.retryable=false``; never a transient marker such as
    # ``overloaded_error`` / ``upstream_disconnect`` / ``timeout_error``.
    ErrorCodeEnum.PROVIDER_QUOTA_EXHAUSTED.value: STREAM_ERROR_TYPE_PROVIDER,
}


# Codes whose gateway marker above replaces the upstream-native ``error.type``.
_GATEWAY_OWNED_STREAM_ERROR_TYPE_CODES: frozenset[str] = frozenset(
    {ErrorCodeEnum.PROVIDER_QUOTA_EXHAUSTED.value}
)


OPENAI_RESPONSES_MESSAGES_PROVIDERS = frozenset(
    {
        ProviderEnum.ARK,
        ProviderEnum.OPENAI,
        # MiMo 已迁移到 unified 路径：``/v1/messages`` 经
        # ``create_via_general_completions`` → ``GeneralMessagesAdapter``
        # （``MIMO_MESSAGES_ENDPOINT_PROFILE``）直连 MiMo 原生 Anthropic
        # Messages 端点，tool_use / tool_result / thinking 块原样透传。
        # Qwen 已迁移到 unified-completions 路径
        # （``OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS``）；
        # ``/v1/messages`` 流量通过 ``QwenLlmAdapter`` →
        # ``create_via_general_completions`` 桥接，不再走 OpenAI
        # Responses bridge（``_create_via_openai_responses``）。
    }
)


class MessagesDispatch(StrEnum):
    """Which adapter family serves a non-streaming ``/v1/messages`` call."""

    RESPONSES = "responses"  # Responses adapter behind the Messages ↔ Responses bridge
    MESSAGES = "messages"  # native Messages adapter
    UNIFIED = "unified"  # unified LLM adapter behind the general_completions bridge


def messages_dispatch(provider: ProviderEnum) -> MessagesDispatch | None:
    """The branch :meth:`MessagesApplicationService.create` takes for ``provider``."""
    if provider in OPENAI_RESPONSES_MESSAGES_PROVIDERS:
        return MessagesDispatch.RESPONSES
    if provider in MESSAGES_PROVIDERS:
        return MessagesDispatch.MESSAGES
    if provider in OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS:
        return MessagesDispatch.UNIFIED
    return None


class MessagesAdapterRouter(Protocol):
    """The router methods a non-streaming messages call resolves its adapter with."""

    def route_responses(self, provider: ProviderEnum, runtime: str | None = ...) -> Any: ...

    def route_messages(self, provider: ProviderEnum, runtime: str | None = ...) -> Any: ...

    def route_llm(self, provider: ProviderEnum, runtime: str | None = ...) -> Any: ...


def non_stream_messages_adapter(
    router: MessagesAdapterRouter, provider: ProviderEnum, runtime: str | None
) -> object | None:
    """The adapter instance a non-streaming messages call of this model would use.

    Same branch and router lookup as :meth:`MessagesApplicationService.create`;
    ``None`` when no branch or adapter serves the pair (the call would fail
    before sending).
    """
    dispatch = messages_dispatch(provider)
    try:
        if dispatch is MessagesDispatch.RESPONSES:
            return router.route_responses(provider, runtime=runtime)
        if dispatch is MessagesDispatch.MESSAGES:
            return router.route_messages(provider, runtime=runtime)
        if dispatch is MessagesDispatch.UNIFIED:
            return router.route_llm(provider, runtime=runtime)
    except ValidationException:
        return None
    return None


def _anthropic_messages_upstream_url(credential: ProviderCredential) -> str:
    """Full POST URL for Anthropic Messages derived from credential base_url."""
    return _resolve_anthropic_messages_post_url(credential.base_url)


def _messages_provider_upstream_url(
    provider: ProviderEnum,
    credential: ProviderCredential,
) -> str:
    """Full POST URL for the provider on the Messages surface (diagnostic only)."""
    if provider == ProviderEnum.ARK:
        return url_under_version(credential.base_url, API_V3_SEGMENT, "/chat/completions")
    if provider == ProviderEnum.MOONSHOT:
        return _resolve_moonshot_chat_completions_url(credential.base_url)
    if provider == ProviderEnum.DEEPSEEK:
        return _resolve_deepseek_chat_completions_url(credential.base_url)
    if provider == ProviderEnum.QWEN:
        return _resolve_qwen_chat_completions_url(credential.base_url)
    if provider == ProviderEnum.MINIMAX:
        return resolve_messages_post_url(credential.base_url)
    if provider == ProviderEnum.ZAI:
        return _resolve_zai_chat_completions_url(credential.base_url)
    return _resolve_anthropic_messages_post_url(credential.base_url)


# Legacy label kept for unified providers without a catalog runtime.
_UNIFIED_UPSTREAM_DEFAULT_LABEL = "openai_chat_completions"
_UPSTREAM_LABEL_OPENAI_RESPONSES = "openai_responses"
_UPSTREAM_LABEL_NATIVE_MESSAGES = "native_messages"


def _unified_messages_upstream_label(provider: ProviderEnum, runtime: str | None) -> str:
    """Catalog adapter key serving unified ``/v1/messages`` traffic (log only).

    Reads ``adapter_keys[MESSAGES_UNIFIED]`` of the active runtime spec so the
    start / retry logs name the real upstream wire (e.g. ``mimo_messages`` for
    MiMo's Anthropic endpoint, ``deepseek_unified`` ...) without per-provider
    branching in the service. Adapters log the resolved POST URL themselves.
    """
    if runtime:
        spec = lookup_active(provider, runtime)
        if spec is not None:
            adapter_key = spec.adapter_keys.get(RuntimeAdapterChannel.MESSAGES_UNIFIED)
            if adapter_key:
                return adapter_key
    return _UNIFIED_UPSTREAM_DEFAULT_LABEL


def _messages_upstream_label(provider: ProviderEnum, runtime: str | None) -> str:
    """Upstream wire label for ``/v1/messages`` dispatch (``[HOP-TIMING]`` only)."""
    if provider in OPENAI_RESPONSES_MESSAGES_PROVIDERS:
        return _UPSTREAM_LABEL_OPENAI_RESPONSES
    if provider in MESSAGES_PROVIDERS:
        return _UPSTREAM_LABEL_NATIVE_MESSAGES
    return _unified_messages_upstream_label(provider, runtime)


def _log_upstream_responses_reasoning(
    responses_request: OpenAIResponsesRequest, messages_request: MessagesRequest
) -> None:
    """[THINKING-TRACE] 打印 GPT(Responses) 最终上游 reasoning 负载。

    仅打 ``reasoning`` 子对象（含 effort + summary），不打 input/消息体，便于
    确认 thinking 是否在 anthropic→responses 转换后真正进入上游请求。
    ``responses_request`` 是 ``OpenAIResponsesRequest`` dataclass（不是 dict），
    直接读 ``.reasoning`` 属性；旧实现对它调 ``.get`` 导致恒打 ``None``。
    """
    logger.info(
        "[THINKING-TRACE] upstream responses(gpt) model=%s reasoning=%s trace_id=%s request_id=%s",
        messages_request.model,
        responses_request.reasoning,
        messages_request.trace_id,
        messages_request.request_id,
    )


def _responses_upstream_url(provider: ProviderEnum, credential: ProviderCredential) -> str:
    """Logical Responses API URL aligned with provider diagnostics."""
    resolved = credential_for_endpoint(credential, ENDPOINT_RESPONSES)
    if provider == ProviderEnum.ARK:
        return url_under_version(resolved.base_url, API_V3_SEGMENT, "/responses")
    return _resolve_responses_url(resolved.base_url)


def _key_endpoint_for_unified_messages(provider: ProviderEnum) -> str | None:
    """Return the credential endpoint filter for key selection.

    After the single-URL consolidation only the OpenAI Responses path
    uses endpoint-scoped keys (``extra_config.endpoints: ["responses"]``).
    All other providers use ``base_url`` directly with no endpoint filter.
    """
    if provider in OPENAI_RESPONSES_MESSAGES_PROVIDERS:
        return ENDPOINT_RESPONSES
    return None


def _pricing_response(billing: TextPricingComputation | None) -> dict | None:
    """Thin alias kept for backward-compatible call sites within this module."""
    return build_pricing_response(billing)


def _estimated_context_tokens(pricing_context: object | None) -> int | None:
    """请求侧上下文 token 估算（pricing policy 在上游调用前算好），供断流补 input。"""
    policy = getattr(pricing_context, "policy", None)
    estimated = getattr(policy, "estimated_context_tokens", None)
    if isinstance(estimated, int) and estimated > 0:
        return estimated
    return None


def _context_length_overflow(
    exc: BaseException,
    command: MessagesCreateCommand,
    model: RegisteredModel,
    pricing_context: object | None,
) -> ContextLengthExceededException | None:
    """``CONTEXT_LENGTH_EXCEEDED`` form of a provider failure (``None`` otherwise)."""
    return context_length_exceeded_exception(
        exc,
        model_id=command.model,
        context_window_tokens=getattr(model, "context_window_tokens", None),
        estimated_tokens=_estimated_context_tokens(pricing_context),
        provider=model.provider.value,
        trace_id=command.trace_id,
        request_id=command.request_id,
    )


def _max_tokens_retry_request(
    exc: BaseException,
    command: MessagesCreateCommand,
    model: RegisteredModel,
    messages_request: MessagesRequest,
    *,
    stream: bool,
) -> MessagesRequest | None:
    """The request for the single retry after an upstream ``max_tokens`` rejection (P-040b).

    Without a request value only a protocol that requires the field sent one:
    its fallback, recomputed here the way the builders do. A limit the
    upstream stated is remembered for the model (``LEARNED_OUTPUT_LIMITS``).
    """
    sent = messages_request.max_tokens
    if sent is None:
        sent = required_max_tokens(
            None, getattr(model, "context_window_tokens", None), _input_tokens(command)
        )
    retry = max_tokens_retry(exc, sent=sent)
    if retry is None:
        return None
    logger.warning(
        "upstream rejected max_tokens, retrying once endpoint=messages stream=%s provider=%s "
        "model=%s sent_max_tokens=%s retry_max_tokens=%s reason=%s trace_id=%s request_id=%s",
        str(stream).lower(),
        model.provider.value,
        command.model,
        sent,
        retry.max_tokens,
        retry.reason.value,
        command.trace_id,
        command.request_id,
    )
    if retry.reason is MaxTokensRetryReason.UPSTREAM_LIMIT:
        LEARNED_OUTPUT_LIMITS.remember(command.model, retry.max_tokens)
    return replace(messages_request, max_tokens=retry.max_tokens)


def _input_tokens(command: MessagesCreateCommand) -> int | None:
    """Text-only input estimate used to keep ``max_tokens`` within the window."""
    return estimate_input_tokens(
        getattr(command, "system", None),
        getattr(command, "messages", None),
        getattr(command, "tools", None),
    )


def _bounded_max_tokens(command: MessagesCreateCommand, model: RegisteredModel) -> int | None:
    """Request ``max_tokens``: caller > model data, within a learned limit and the window.

    ``None`` stays ``None`` unless the upstream stated a limit for the model
    earlier (any protocol accepts a value within its own limit); the builders
    of required-field protocols then apply their fallback (P-040).
    """
    value = model.effective_max_tokens(command.max_tokens)
    learned = LEARNED_OUTPUT_LIMITS.get(command.model)
    if learned is not None and (value is None or value > learned):
        value = learned
    if value is None or value <= 0:
        return value
    bounded = clip_to_context(
        value, getattr(model, "context_window_tokens", None), _input_tokens(command)
    )
    if bounded != value:
        logger.info(
            "max_tokens kept within the context window model=%s requested=%s sent=%s "
            "trace_id=%s request_id=%s",
            command.model,
            value,
            bounded,
            command.trace_id,
            command.request_id,
        )
    return bounded


class MessagesApplicationService:
    """
    Messages API use case: ``/v1/anthropic/messages`` (Anthropic-only) and
    ``/v1/messages`` (Claude-shaped body; routes by model to OpenAI Responses
    or Anthropic Messages).
    """

    def __init__(
        self,
        model_registry_service: ModelRegistryService,
        api_key_selector: ApiKeySelector,
        provider_adapter_router: ProviderAdapterRouter,
        usage_billing_repository: UsageBillingRecordRepository,
        text_pricing_calculator: TextPricingCalculator | None = None,
        api_pool_repository: ApiPoolRepository | None = None,
        credential_resolver: CredentialResolver | None = None,
        model_callability_service: ModelCallabilityService | None = None,
        mcp_tool_orchestration_service: MessagesMcpToolOrchestrationService | None = None,
        prefirst_retry_policy: PrefirstRetryPolicy | None = None,
        prompt_cache_resolver: PromptCacheScopeResolver | None = None,
    ) -> None:
        """
        Initialize the Messages / unified Messages application service.

        :param model_registry_service: resolves model configuration per request model id.
        :param api_key_selector: selects provider credentials with retry semantics.
        :param provider_adapter_router: resolves Messages or Responses adapters by provider.
        :param usage_billing_repository: persists usage after successful calls.
        :param api_pool_repository: dedicated-pool reads used to enforce
            company access on ``model_config.api_pool_uuid``-bound models
            (migration 038). ``None`` disables the lookup, in which case a
            dedicated model is rejected fail-closed: the gate never opens
            without a repository to consult.
        :param prefirst_retry_policy: pre-first-event stream retry count /
            backoff / jitter built from the ``MESSAGES_STREAM_PREFIRST_*``
            settings by the composition root. ``None`` uses the settings
            defaults (``PrefirstRetryPolicy()``).
        :param prompt_cache_resolver: where the model's prompt-cache
            declaration comes from. ``None`` reads the model's API
            pool through ``api_pool_repository``.
        """
        self._model_registry_service = model_registry_service
        self._api_key_selector = api_key_selector
        self._provider_adapter_router = provider_adapter_router
        self._usage_billing_repository = usage_billing_repository
        self._text_pricing_calculator = text_pricing_calculator
        self._api_pool_repository = api_pool_repository
        self._prompt_cache_resolver: PromptCacheScopeResolver = (
            prompt_cache_resolver or PoolPromptCacheScopeResolver(api_pool_repository)
        )
        self._credential_resolver = credential_resolver or CredentialResolver(
            api_key_selector, DedicatedAccessGuard(api_pool_repository)
        )
        self._model_callability_service = model_callability_service
        self._mcp_tool_orchestration_service = mcp_tool_orchestration_service
        self._prefirst_retry_policy = (
            prefirst_retry_policy if prefirst_retry_policy is not None else PrefirstRetryPolicy()
        )

    def _assert_endpoint_provider(
        self,
        require_provider: ProviderEnum | None,
        model: RegisteredModel,
        model_id: str,
    ) -> None:
        """
        Ensure the resolved model matches an endpoint-specific provider constraint.

        :param require_provider: if set, the model must use this provider.
        :param model: resolved registry model for the request.
        :param model_id: client-supplied model identifier (for error messages).
        :raises ValidationException: when the model's provider does not match.
        """
        if require_provider is not None and model.provider != require_provider:
            raise ValidationException(
                message=f"model {model_id} is not available on this endpoint",
                code=ErrorCodeEnum.VALIDATION_ERROR,
            )

    async def _require_callable(self, model, principal, at_utc) -> None:
        if self._model_callability_service is None:
            return
        decision = await self._model_callability_service.evaluate_registered(
            model,
            principal=principal,
            at_utc=at_utc,
        )
        self._model_callability_service.require_callable(decision)

    async def create(
        self,
        command: MessagesCreateCommand,
        *,
        require_provider: ProviderEnum | None = None,
    ) -> MessagesResult:
        """
        Run a non-streaming Messages completion (Anthropic and/or OpenAI via Responses).

        :param command: Claude-shaped messages command from the API layer.
        :param require_provider: optional restriction (e.g. Anthropic-only on
            ``/v1/anthropic/messages``).
        :return: ``MessagesResult`` normalized for the Claude response schema.
        :raises ProviderException: on provider failures or missing keys.
        :raises ValidationException: when ``require_provider`` rejects the model.
        """
        billing_at_utc = capture_billing_at_utc()
        model = await self._model_registry_service.get_model_config(command.model)
        self._assert_endpoint_provider(require_provider, model, command.model)
        await self._require_callable(model, command.principal, billing_at_utc)
        pricing_context = await ensure_text_model_billable(
            calculator=self._text_pricing_calculator,
            model=model,
            billing_at_utc=billing_at_utc,
            context_payload=messages_context_payload(command),
        )
        key_endpoint = _key_endpoint_for_unified_messages(model.provider)
        messages_request = await self._build_messages_request_for_call(command, model)
        _validate_messages_request_for_provider(model.provider, messages_request)
        keys = await self._credential_resolver.resolve(
            model,
            company_uuid=command.principal.company_uuid,
            endpoint=key_endpoint,
            at_utc=billing_at_utc,
        )
        relay_context = await self._build_relay_context_for_call(command, model)

        last_retryable_error: RetryableProviderException | None = None
        mcp_usage_recorded = False
        max_tokens_retries = 0
        # At most MAX_KEY_ATTEMPTS_PER_REQUEST keys per request (retry
        # amplification guard; see app.config.constants). A ``max_tokens``
        # rejection re-queues the same key, MAX_TOKENS_RETRIES_PER_CALL times
        # per call (P-040b). The per-call bound the Me core publishes and
        # enforces counts both (``max_upstream_sends_per_call``).
        key_queue = KeyAttemptQueue(limit_key_attempts(keys))
        dispatch = messages_dispatch(model.provider)
        for credential in key_queue:
            try:
                if dispatch is MessagesDispatch.RESPONSES:
                    responses_credential = credential_for_endpoint(credential, ENDPOINT_RESPONSES)
                    logger.info(
                        "provider call start endpoint=messages upstream=openai_responses "
                        "provider=%s model=%s key_id=%s upstream_url=%s trace_id=%s "
                        "request_id=%s",
                        model.provider.value,
                        command.model,
                        responses_credential.key_id,
                        _responses_upstream_url(model.provider, responses_credential),
                        command.trace_id,
                        command.request_id,
                    )
                    out = await self._create_via_openai_responses(
                        model.provider,
                        messages_request,
                        relay_context,
                        responses_credential,
                        runtime=model.runtime,
                    )
                elif dispatch is MessagesDispatch.MESSAGES:
                    adapter = self._provider_adapter_router.route_messages(
                        model.provider, runtime=model.runtime
                    )
                    messages_credential = credential
                    logger.info(
                        "provider call start endpoint=messages provider=%s model=%s key_id=%s "
                        "upstream_url=%s trace_id=%s request_id=%s",
                        model.provider.value,
                        command.model,
                        credential.key_id,
                        _messages_provider_upstream_url(model.provider, credential),
                        command.trace_id,
                        command.request_id,
                    )
                    if command.mcp is None:
                        out = await adapter.generate_messages(
                            request=messages_request,
                            relay_context=relay_context,
                            credential=messages_credential,
                        )
                    else:
                        if self._mcp_tool_orchestration_service is None:
                            raise ProviderException(
                                message="MCP service is not configured",
                                code=ErrorCodeEnum.MCP_SERVER_NOT_CONFIGURED,
                            )
                        if not supports_messages_mcp(model.provider, model.provider_model_name):
                            raise ProviderException(
                                message="MCP is not supported for this Messages model",
                                code=ErrorCodeEnum.MCP_UNSUPPORTED,
                            )

                        async def invoke_model(
                            turn_messages: list[dict], turn_tools: list[dict]
                        ) -> MessagesResult:
                            return await adapter.generate_messages(
                                request=replace(
                                    messages_request,
                                    messages=turn_messages,
                                    tools=turn_tools,
                                    tool_choice="auto",
                                ),
                                relay_context=relay_context,
                                credential=messages_credential,
                            )

                        async def record_mcp_turn_usage(usage: dict[str, int]) -> None:
                            await record_text_usage(
                                repository=self._usage_billing_repository,
                                calculator=self._text_pricing_calculator,
                                trace_id=command.trace_id,
                                request_id=command.request_id,
                                provider=model.provider.value,
                                model_id=command.model,
                                model=model,
                                usage=usage,
                                input_tokens_include_cache=messages_input_tokens_include_cache(
                                    model.provider
                                ),
                                billing_at_utc=billing_at_utc,
                                pricing_context=pricing_context,
                            )

                        out = await self._mcp_tool_orchestration_service.run(
                            options=command.mcp,
                            messages=messages_request.messages,
                            invoke_model=invoke_model,
                            record_usage=record_mcp_turn_usage,
                            trace_id=command.trace_id,
                            request_id=command.request_id,
                        )
                        mcp_usage_recorded = True
                elif dispatch is MessagesDispatch.UNIFIED:
                    messages_credential = credential
                    logger.info(
                        "provider call start endpoint=messages upstream=%s "
                        "provider=%s model=%s key_id=%s trace_id=%s request_id=%s",
                        _unified_messages_upstream_label(model.provider, model.runtime),
                        model.provider.value,
                        command.model,
                        credential.key_id,
                        command.trace_id,
                        command.request_id,
                    )
                    out = await create_via_general_completions(
                        router=self._provider_adapter_router,
                        provider=model.provider,
                        messages_request=messages_request,
                        relay_context=relay_context,
                        credential=messages_credential,
                        runtime=model.runtime,
                    )
                else:
                    raise ProviderException(
                        message=f"unsupported provider for messages: {model.provider.value}",
                        code=ErrorCodeEnum.VALIDATION_ERROR,
                    )

                if not mcp_usage_recorded:
                    billing = await record_text_usage(
                        repository=self._usage_billing_repository,
                        calculator=self._text_pricing_calculator,
                        trace_id=command.trace_id,
                        request_id=command.request_id,
                        provider=out.provider,
                        model_id=command.model,
                        model=model,
                        usage=out.usage,
                        input_tokens_include_cache=messages_input_tokens_include_cache(
                            model.provider
                        ),
                        billing_at_utc=billing_at_utc,
                        pricing_context=pricing_context,
                    )
                    out.pricing = _pricing_response(billing)
                elif self._text_pricing_calculator is not None:
                    aggregate_billing = await self._text_pricing_calculator.compute(
                        pricing_uuid=model.pricing_uuid,
                        model_id=command.model,
                        provider=out.provider,
                        provider_model=model.provider_model_name,
                        usage=out.usage,
                        tokens_multiplier=model.tokens_multiplier,
                        tokens_price_adjustment_percent=model.tokens_price_adjustment_percent,
                        cost_token_pricing=model.cost_token_pricing,
                        at_utc=billing_at_utc,
                        request_context=pricing_context,
                    )
                    out.pricing = _pricing_response(aggregate_billing)
                if model.provider in OPENAI_RESPONSES_MESSAGES_PROVIDERS:
                    logger.info(
                        "provider call success endpoint=messages upstream=openai_responses "
                        "provider=%s model=%s key_id=%s upstream_url=%s trace_id=%s "
                        "request_id=%s",
                        model.provider.value,
                        command.model,
                        responses_credential.key_id,
                        _responses_upstream_url(model.provider, responses_credential),
                        command.trace_id,
                        command.request_id,
                    )
                elif model.provider in MESSAGES_PROVIDERS:
                    logger.info(
                        "provider call success endpoint=messages provider=%s model=%s key_id=%s "
                        "upstream_url=%s trace_id=%s request_id=%s",
                        model.provider.value,
                        command.model,
                        credential.key_id,
                        _messages_provider_upstream_url(model.provider, credential),
                        command.trace_id,
                        command.request_id,
                    )
                # Truncation is reported as ``max_tokens`` whatever the spelling.
                out.stop_reason = to_messages_stop_reason(out.stop_reason)
                return out
            except NonRetryableProviderException as exc:
                failure = _context_length_overflow(exc, command, model, pricing_context) or exc
                await record_failed_attempt_usage(
                    exc=exc,
                    repository=self._usage_billing_repository,
                    calculator=self._text_pricing_calculator,
                    trace_id=command.trace_id,
                    request_id=command.request_id,
                    provider=model.provider.value,
                    model_id=command.model,
                    model=model,
                    input_tokens_include_cache=messages_input_tokens_include_cache(model.provider),
                    billing_at_utc=billing_at_utc,
                    pricing_context=pricing_context,
                )
                retried = None
                if max_tokens_retries < MAX_TOKENS_RETRIES_PER_CALL:
                    retried = _max_tokens_retry_request(
                        exc, command, model, messages_request, stream=False
                    )
                if retried is not None:
                    max_tokens_retries += 1
                    messages_request = retried
                    key_queue.repeat_current()
                    continue
                raise ProviderException(
                    message=failure.message,
                    code=ErrorCodeEnum(failure.code),
                    status_code=failure.status_code,
                    upstream_error=failure.upstream_error,
                ) from failure
            except (RetryableProviderException, httpx.HTTPError) as raw_exc:
                exc = _as_retryable_provider_exception(
                    raw_exc,
                    provider=model.provider.value,
                    operation="messages provider call",
                )
                await record_failed_attempt_usage(
                    exc=raw_exc,
                    repository=self._usage_billing_repository,
                    calculator=self._text_pricing_calculator,
                    trace_id=command.trace_id,
                    request_id=command.request_id,
                    provider=model.provider.value,
                    model_id=command.model,
                    model=model,
                    input_tokens_include_cache=messages_input_tokens_include_cache(model.provider),
                    billing_at_utc=billing_at_utc,
                    pricing_context=pricing_context,
                )
                retried = None
                if max_tokens_retries < MAX_TOKENS_RETRIES_PER_CALL:
                    retried = _max_tokens_retry_request(
                        raw_exc, command, model, messages_request, stream=False
                    )
                if retried is not None:
                    max_tokens_retries += 1
                    messages_request = retried
                    key_queue.repeat_current()
                    continue
                # An oversized payload fails on every key: stop before failover.
                overflow = _context_length_overflow(raw_exc, command, model, pricing_context)
                if overflow is not None:
                    raise ProviderException(
                        message=overflow.message,
                        code=ErrorCodeEnum(overflow.code),
                        status_code=overflow.status_code,
                        upstream_error=overflow.upstream_error,
                    ) from overflow
                last_retryable_error = exc
                record_quota_exhausted(
                    exc,
                    provider=model.provider.value,
                    model=command.model,
                    key_id=credential.key_id,
                    trace_id=command.trace_id,
                    request_id=command.request_id,
                )
                if model.provider in OPENAI_RESPONSES_MESSAGES_PROVIDERS:
                    log_with_upstream_detail(
                        logger.warning,
                        exc,
                        "provider call retryable endpoint=messages provider=%s model=%s key_id=%s "
                        "upstream_url=%s code=%s trace_id=%s request_id=%s",
                        model.provider.value,
                        command.model,
                        credential.key_id,
                        _responses_upstream_url(model.provider, credential),
                        exc.code,
                        command.trace_id,
                        command.request_id,
                    )
                elif model.provider in MESSAGES_PROVIDERS:
                    log_with_upstream_detail(
                        logger.warning,
                        exc,
                        "provider call retryable endpoint=messages provider=%s model=%s key_id=%s "
                        "upstream_url=%s code=%s trace_id=%s request_id=%s",
                        model.provider.value,
                        command.model,
                        credential.key_id,
                        _messages_provider_upstream_url(model.provider, credential),
                        exc.code,
                        command.trace_id,
                        command.request_id,
                    )
                elif model.provider in OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS:
                    log_with_upstream_detail(
                        logger.warning,
                        exc,
                        "provider call retryable endpoint=messages "
                        "upstream=%s provider=%s model=%s key_id=%s "
                        "code=%s trace_id=%s request_id=%s",
                        _unified_messages_upstream_label(model.provider, model.runtime),
                        model.provider.value,
                        command.model,
                        credential.key_id,
                        exc.code,
                        command.trace_id,
                        command.request_id,
                    )
                else:
                    log_with_upstream_detail(
                        logger.warning,
                        exc,
                        "provider call retryable endpoint=messages provider=%s model=%s key_id=%s "
                        "upstream_url=%s code=%s trace_id=%s request_id=%s",
                        model.provider.value,
                        command.model,
                        credential.key_id,
                        _responses_upstream_url(model.provider, credential),
                        exc.code,
                        command.trace_id,
                        command.request_id,
                    )
                continue

        if last_retryable_error is not None:
            # Exhausted quota answers 503 (not the upstream 402); other codes unchanged.
            raise exhausted_failover_exception(last_retryable_error) from last_retryable_error
        raise ProviderException(
            message="no available provider key after retry attempts",
            code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
        )

    async def create_with_explicit_provider(
        self,
        command: MessagesCreateCommand,
        *,
        model: RegisteredModel,
        credential: ProviderCredential,
    ) -> MessagesResult:
        """
        Run a non-streaming unified Messages call with request-provided routing.

        Test endpoints use this to bypass SQL-backed model and API-key lookup.
        """
        messages_request = await self._build_messages_request_for_call(command, model)
        relay_context = await self._build_relay_context_for_call(command, model)

        try:
            if model.provider in OPENAI_RESPONSES_MESSAGES_PROVIDERS:
                logger.info(
                    "provider call start endpoint=test/messages upstream=openai_responses "
                    "provider=%s model=%s key_id=%s upstream_url=%s trace_id=%s request_id=%s",
                    model.provider.value,
                    command.model,
                    credential.key_id,
                    _responses_upstream_url(model.provider, credential),
                    command.trace_id,
                    command.request_id,
                )
                out = await self._create_via_openai_responses(
                    model.provider,
                    messages_request,
                    relay_context,
                    credential,
                    runtime=model.runtime,
                )
            elif model.provider in MESSAGES_PROVIDERS:
                adapter = self._provider_adapter_router.route_messages(
                    model.provider, runtime=model.runtime
                )
                messages_credential = credential
                logger.info(
                    "provider call start endpoint=test/messages provider=%s model=%s key_id=%s "
                    "upstream_url=%s trace_id=%s request_id=%s",
                    model.provider.value,
                    command.model,
                    credential.key_id,
                    _messages_provider_upstream_url(model.provider, credential),
                    command.trace_id,
                    command.request_id,
                )
                out = await adapter.generate_messages(
                    request=messages_request,
                    relay_context=relay_context,
                    credential=messages_credential,
                )
            elif model.provider in OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS:
                messages_credential = credential
                logger.info(
                    "provider call start endpoint=test/messages "
                    "upstream=%s provider=%s model=%s key_id=%s "
                    "trace_id=%s request_id=%s",
                    _unified_messages_upstream_label(model.provider, model.runtime),
                    model.provider.value,
                    command.model,
                    credential.key_id,
                    command.trace_id,
                    command.request_id,
                )
                out = await create_via_general_completions(
                    router=self._provider_adapter_router,
                    provider=model.provider,
                    messages_request=messages_request,
                    relay_context=relay_context,
                    credential=messages_credential,
                    runtime=model.runtime,
                )
            else:
                raise ProviderException(
                    message=f"unsupported provider for messages: {model.provider.value}",
                    code=ErrorCodeEnum.VALIDATION_ERROR,
                )
        except NonRetryableProviderException as exc:
            raise ProviderException(
                message=exc.message,
                code=ErrorCodeEnum(exc.code),
                status_code=exc.status_code,
                upstream_error=exc.upstream_error,
            ) from exc
        except (RetryableProviderException, httpx.HTTPError) as raw_exc:
            exc = _as_retryable_provider_exception(
                raw_exc,
                provider=model.provider.value,
                operation="messages provider call",
            )
            raise exhausted_failover_exception(exc) from exc

        logger.info(
            "provider call success endpoint=test/messages provider=%s model=%s "
            "key_id=%s trace_id=%s request_id=%s",
            model.provider.value,
            command.model,
            credential.key_id,
            command.trace_id,
            command.request_id,
        )
        return out

    async def _create_via_openai_responses(
        self,
        provider: ProviderEnum,
        messages_request: MessagesRequest,
        relay_context: RelayContext,
        credential,
        runtime: str | None = None,
    ) -> MessagesResult:
        """
        Convert Claude-shaped input to OpenAI Responses, then map the result back.

        :param provider: registry provider (OpenAI-compatible vendors share the Responses adapter).
        :param messages_request: domain messages request built from the command.
        :param relay_context: trace and timeout metadata for the provider call.
        :param credential: selected API key bundle for the upstream call.
        :param runtime: optional provider runtime discriminator copied from
            ``model.runtime``. Forwarded to the router so runtime-aware
            traffic still bridges through the OpenAI-compatible Responses
            adapter when the catalog declares one for the spec.
        :return: ``MessagesResult`` in Claude message shape.
        """
        adapter = self._provider_adapter_router.route_responses(provider, runtime=runtime)
        responses_request = await anthropic_messages_to_openai_responses_request(
            messages_request,
            effort_menu=ResponsesEffortMenu.from_relay_context(relay_context),
        )
        _log_upstream_responses_reasoning(responses_request, messages_request)
        result = await adapter.generate_responses(
            request=responses_request,
            relay_context=relay_context,
            credential=credential,
        )
        return result_openai_to_claude(result)

    async def create_stream(
        self,
        command: MessagesCreateCommand,
        *,
        require_provider: ProviderEnum | None = None,
    ) -> AsyncIterator[str]:
        """
        Run a streaming Messages completion and yield SSE-framed Claude events.

        :param command: Claude-shaped messages command from the API layer.
        :param require_provider: optional restriction for endpoint-specific routing.
        :return: async iterator of ``data: …\\n\\n`` strings including a final ``[DONE]``.
        :raises ProviderException: on provider failures or missing keys.
        :raises ValidationException: when ``require_provider`` rejects the model.
        """
        billing_at_utc = capture_billing_at_utc()
        model = await self._model_registry_service.get_model_config(command.model)
        mark_hop("model_config")
        self._assert_endpoint_provider(require_provider, model, command.model)
        await self._require_callable(model, command.principal, billing_at_utc)
        mark_hop("callable")
        pricing_context = await ensure_text_model_billable(
            calculator=self._text_pricing_calculator,
            model=model,
            billing_at_utc=billing_at_utc,
            context_payload=messages_context_payload(command),
        )
        mark_hop("pricing_ready")
        key_endpoint = _key_endpoint_for_unified_messages(model.provider)
        messages_request = await self._build_messages_request_for_call(command, model)
        _validate_messages_request_for_provider(model.provider, messages_request)
        mark_hop("request_built")
        keys = await self._credential_resolver.resolve(
            model,
            company_uuid=command.principal.company_uuid,
            endpoint=key_endpoint,
            at_utc=billing_at_utc,
        )
        mark_hop("keys_resolved")
        dispatch = UnifiedStreamDispatch(
            command=command,
            model=model,
            messages_request=messages_request,
            relay_context=await self._build_relay_context_for_call(command, model),
            billing_at_utc=billing_at_utc,
            pricing_context=pricing_context,
            # Capped candidate list; ``_open_stream_attempt`` additionally
            # enforces the cumulative budget across the pre-first-event replay.
            keys=limit_key_attempts(keys),
        )
        first_attempt = await self._open_stream_attempt(dispatch, dispatch.keys)
        mark_hop("dispatched")
        if first_attempt is None:
            last_retryable_error = dispatch.last_retryable_error
            if last_retryable_error is not None:
                raise exhausted_failover_exception(last_retryable_error) from last_retryable_error
            raise ProviderException(
                message="no available provider key after retry attempts",
                code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            )
        return self._relay_unified_stream(dispatch, first_attempt)

    async def _open_stream_attempt(
        self,
        dispatch: UnifiedStreamDispatch,
        credentials: list[ProviderCredential],
    ) -> StreamAttempt | None:
        """
        Open one upstream stream, failing over across ``credentials`` in order.

        Shared by the initial dispatch and the transparent pre-first-event retry
        so both use the same key failover. Every credential tried increments
        ``dispatch.key_attempts``; retryable failures land in
        ``dispatch.last_retryable_error``.

        :return: the established stream, or ``None`` when every key failed retryably.
        :raises ProviderException: on non-retryable provider failures.
        """
        command = dispatch.command
        model = dispatch.model
        messages_request = dispatch.messages_request
        relay_context = dispatch.relay_context
        billing_at_utc = dispatch.billing_at_utc
        pricing_context = dispatch.pricing_context
        # A ``max_tokens`` rejection re-queues the same key once per request (P-040b).
        key_queue = KeyAttemptQueue(credentials)
        for credential in key_queue:
            if dispatch.attempts_remaining() <= 0:
                # Cumulative per-request budget (initial dispatch + replay)
                # is spent: stop failing over instead of amplifying further.
                logger.warning(
                    "provider call attempt budget exhausted endpoint=messages stream=true "
                    "provider=%s model=%s key_attempts=%d trace_id=%s request_id=%s",
                    model.provider.value,
                    command.model,
                    dispatch.key_attempts,
                    command.trace_id,
                    command.request_id,
                )
                break
            dispatch.key_attempts += 1
            dispatch.attempted_key_ids.add(credential.key_id)
            try:
                if model.provider in OPENAI_RESPONSES_MESSAGES_PROVIDERS:
                    responses_credential = credential_for_endpoint(credential, ENDPOINT_RESPONSES)
                    logger.info(
                        "provider call start endpoint=messages stream=true upstream=openai_responses "
                        "provider=%s model=%s key_id=%s upstream_url=%s trace_id=%s request_id=%s",
                        model.provider.value,
                        command.model,
                        responses_credential.key_id,
                        _responses_upstream_url(model.provider, responses_credential),
                        command.trace_id,
                        command.request_id,
                    )
                    adapter = self._provider_adapter_router.route_responses(
                        model.provider, runtime=model.runtime
                    )
                    responses_request = await anthropic_messages_to_openai_responses_request(
                        messages_request,
                        effort_menu=ResponsesEffortMenu.from_relay_context(relay_context),
                    )
                    _log_upstream_responses_reasoning(responses_request, messages_request)
                    stream_result = await adapter.generate_responses_stream(
                        request=responses_request,
                        relay_context=relay_context,
                        credential=responses_credential,
                    )
                    stream_events = stream_openai_to_claude(stream_result.events)
                    usage = stream_result.usage
                elif model.provider in MESSAGES_PROVIDERS:
                    adapter = self._provider_adapter_router.route_messages(
                        model.provider, runtime=model.runtime
                    )
                    messages_credential = credential
                    logger.info(
                        "provider call start endpoint=messages stream=true provider=%s model=%s "
                        "key_id=%s upstream_url=%s trace_id=%s request_id=%s",
                        model.provider.value,
                        command.model,
                        credential.key_id,
                        _messages_provider_upstream_url(model.provider, credential),
                        command.trace_id,
                        command.request_id,
                    )
                    if command.mcp is None:
                        stream_result = await adapter.generate_messages_stream(
                            request=messages_request,
                            relay_context=relay_context,
                            credential=messages_credential,
                        )
                    else:
                        if self._mcp_tool_orchestration_service is None:
                            raise ProviderException(
                                message="MCP service is not configured",
                                code=ErrorCodeEnum.MCP_SERVER_NOT_CONFIGURED,
                            )
                        if not supports_messages_mcp(model.provider, model.provider_model_name):
                            raise ProviderException(
                                message="MCP is not supported for this Messages model",
                                code=ErrorCodeEnum.MCP_UNSUPPORTED,
                            )

                        async def invoke_model_stream(
                            turn_messages: list[dict], turn_tools: list[dict]
                        ):
                            return await adapter.generate_messages_stream(
                                request=replace(
                                    messages_request,
                                    messages=turn_messages,
                                    tools=turn_tools,
                                    tool_choice="auto",
                                ),
                                relay_context=relay_context,
                                credential=messages_credential,
                            )

                        async def record_mcp_turn_usage(turn_usage: dict[str, int]) -> None:
                            await record_text_usage(
                                repository=self._usage_billing_repository,
                                calculator=self._text_pricing_calculator,
                                trace_id=command.trace_id,
                                request_id=command.request_id,
                                provider=model.provider.value,
                                model_id=command.model,
                                model=model,
                                usage=turn_usage,
                                input_tokens_include_cache=messages_input_tokens_include_cache(
                                    model.provider
                                ),
                                billing_at_utc=billing_at_utc,
                                pricing_context=pricing_context,
                            )

                        stream_result = await self._mcp_tool_orchestration_service.run_stream(
                            options=command.mcp,
                            messages=messages_request.messages,
                            invoke_model_stream=invoke_model_stream,
                            record_usage=record_mcp_turn_usage,
                            trace_id=command.trace_id,
                            request_id=command.request_id,
                        )
                        dispatch.mcp_usage_recorded = True
                    stream_events = stream_result.events
                    usage = stream_result.usage
                elif model.provider in OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS:
                    messages_credential = credential
                    logger.info(
                        "provider call start endpoint=messages stream=true "
                        "upstream=%s provider=%s model=%s key_id=%s "
                        "trace_id=%s request_id=%s",
                        _unified_messages_upstream_label(model.provider, model.runtime),
                        model.provider.value,
                        command.model,
                        credential.key_id,
                        command.trace_id,
                        command.request_id,
                    )
                    usage = {}
                    stream_events = await stream_via_general_completions(
                        router=self._provider_adapter_router,
                        provider=model.provider,
                        messages_request=messages_request,
                        relay_context=relay_context,
                        credential=messages_credential,
                        usage_sink=usage,
                        runtime=model.runtime,
                    )
                else:
                    raise ProviderException(
                        message=f"unsupported provider for messages: {model.provider.value}",
                        code=ErrorCodeEnum.VALIDATION_ERROR,
                    )
                return StreamAttempt(events=stream_events, usage=usage, credential=credential)
            except NonRetryableProviderException as exc:
                retried = None
                if not dispatch.max_tokens_retried:
                    retried = _max_tokens_retry_request(
                        exc, command, model, messages_request, stream=True
                    )
                if retried is not None:
                    dispatch.max_tokens_retried = True
                    dispatch.messages_request = messages_request = retried
                    key_queue.repeat_current()
                    continue
                failure = _context_length_overflow(exc, command, model, pricing_context) or exc
                raise ProviderException(
                    message=failure.message,
                    code=ErrorCodeEnum(failure.code),
                    status_code=failure.status_code,
                    upstream_error=failure.upstream_error,
                ) from failure
            except (RetryableProviderException, httpx.HTTPError) as raw_exc:
                exc = _as_retryable_provider_exception(
                    raw_exc,
                    provider=model.provider.value,
                    operation="messages provider call",
                )
                retried = None
                if not dispatch.max_tokens_retried:
                    retried = _max_tokens_retry_request(
                        raw_exc, command, model, messages_request, stream=True
                    )
                if retried is not None:
                    dispatch.max_tokens_retried = True
                    dispatch.messages_request = messages_request = retried
                    key_queue.repeat_current()
                    continue
                # An oversized payload fails on every key: stop before failover.
                overflow = _context_length_overflow(raw_exc, command, model, pricing_context)
                if overflow is not None:
                    raise ProviderException(
                        message=overflow.message,
                        code=ErrorCodeEnum(overflow.code),
                        status_code=overflow.status_code,
                        upstream_error=overflow.upstream_error,
                    ) from overflow
                dispatch.last_retryable_error = exc
                record_quota_exhausted(
                    exc,
                    provider=model.provider.value,
                    model=command.model,
                    key_id=credential.key_id,
                    trace_id=command.trace_id,
                    request_id=command.request_id,
                )
                if model.provider in OPENAI_RESPONSES_MESSAGES_PROVIDERS:
                    log_with_upstream_detail(
                        logger.warning,
                        exc,
                        "provider call retryable endpoint=messages stream=true provider=%s model=%s "
                        "key_id=%s upstream_url=%s code=%s trace_id=%s request_id=%s",
                        model.provider.value,
                        command.model,
                        credential.key_id,
                        _responses_upstream_url(model.provider, credential),
                        exc.code,
                        command.trace_id,
                        command.request_id,
                    )
                elif model.provider in MESSAGES_PROVIDERS:
                    log_with_upstream_detail(
                        logger.warning,
                        exc,
                        "provider call retryable endpoint=messages stream=true provider=%s model=%s "
                        "key_id=%s upstream_url=%s code=%s trace_id=%s request_id=%s",
                        model.provider.value,
                        command.model,
                        credential.key_id,
                        _messages_provider_upstream_url(model.provider, credential),
                        exc.code,
                        command.trace_id,
                        command.request_id,
                    )
                elif model.provider in OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS:
                    log_with_upstream_detail(
                        logger.warning,
                        exc,
                        "provider call retryable endpoint=messages stream=true "
                        "upstream=%s provider=%s model=%s key_id=%s "
                        "code=%s trace_id=%s request_id=%s",
                        _unified_messages_upstream_label(model.provider, model.runtime),
                        model.provider.value,
                        command.model,
                        credential.key_id,
                        exc.code,
                        command.trace_id,
                        command.request_id,
                    )
                else:
                    log_with_upstream_detail(
                        logger.warning,
                        exc,
                        "provider call retryable endpoint=messages stream=true provider=%s model=%s "
                        "key_id=%s upstream_url=%s code=%s trace_id=%s request_id=%s",
                        model.provider.value,
                        command.model,
                        credential.key_id,
                        _responses_upstream_url(model.provider, credential),
                        exc.code,
                        command.trace_id,
                        command.request_id,
                    )
                continue
        return None

    def _relay_unified_stream(
        self,
        dispatch: UnifiedStreamDispatch,
        first_attempt: StreamAttempt,
    ) -> AsyncIterator[str]:
        """
        Relay an established upstream stream as SSE frames and settle billing once.

        The upstream iterator is wrapped by ``iter_with_prefirst_retry``: a
        transport drop before the first event reopens the stream, after a
        jittered backoff, up to ``prefirst_retry_policy.max_retries`` times
        within the request's attempt budget (see
        ``messages_stream_prefirst_retry``); only the final attempt's usage sink
        is billed.

        :param dispatch: per-request dispatch state (keys, counters, billing inputs).
        :param first_attempt: stream opened by the initial key-failover dispatch.
        :return: async iterator of ``data: …\\n\\n`` strings including a final ``[DONE]``.
        """
        command = dispatch.command
        model = dispatch.model
        billing_at_utc = dispatch.billing_at_utc
        pricing_context = dispatch.pricing_context
        provider = model.provider.value
        hop_timer = current_hop_timer()
        retry_state = PrefirstRetryState(current=first_attempt)

        async def _reopen() -> StreamAttempt | None:
            candidates = retry_candidates(dispatch.keys, retry_state.current.credential)
            return await self._open_stream_attempt(dispatch, candidates)

        async def _reopen_after_quota() -> StreamAttempt | None:
            # Exhausted quota is a property of the key: never reuse a key this
            # request already tried; the shared attempt budget still applies.
            candidates = quota_failover_candidates(dispatch.keys, dispatch.attempted_key_ids)
            if not candidates:
                return None
            return await self._open_stream_attempt(dispatch, candidates)

        stream_events = iter_with_prefirst_retry(
            retry_state,
            reopen=_reopen,
            # MCP orchestration may already have run tools: no quota failover either.
            reopen_after_quota=_reopen_after_quota if command.mcp is None else None,
            # MCP orchestration records per-turn usage and may already have run
            # tools; replaying it is not side-effect free, so it never retries.
            policy=(
                self._prefirst_retry_policy
                if command.mcp is None
                else self._prefirst_retry_policy.without_retries()
            ),
            # Replays share the request's cumulative key-attempt budget.
            attempts_remaining=dispatch.attempts_remaining,
            log_context=PrefirstRetryLogContext(
                provider=provider,
                model=command.model,
                trace_id=command.trace_id,
                request_id=command.request_id,
            ),
        )

        async def _stream_and_record() -> AsyncIterator[str]:
            """
            Forward streamed events and record usage when token totals are present.

            Token fields in SSE ``usage`` dicts are scaled by the model's
            billing multiplier before yielding so that downstream consumers
            never see raw actual_tokens.

            Client-side stop / disconnect cancels this generator before the
            final ``message_delta`` (which carries the authoritative
            ``output_tokens``) arrives; in that case the ``finally`` block
            corrects the usage sink from the chars already forwarded and
            marks the row ``stream_truncated`` (see ``stream_truncation``).

            :return: SSE chunks for the HTTP layer.
            """
            billing = None
            completed = False
            streamed_chars = 0
            saw_terminal_event = False
            # A message_delta arrived; only then is a later message_stop a real
            # end of turn (P-042).
            saw_message_delta = False
            # A message_stop arrived with no message_delta before it: held back,
            # and the stream is reported as an upstream disconnect instead.
            bare_message_stop = False
            # The upstream ended the turn with an error event that was forwarded:
            # the caller already has the real reason, so no disconnect is invented.
            saw_error_event = False
            # The upstream rejected the input as too long: nothing was generated,
            # so no "no message_stop" frame and no truncation estimate either.
            context_overflow = False
            # Set when the upstream failed the turn (error frame or error event):
            # such a stream is not billed to the caller, only its cost.
            failure_code: str | None = None
            try:
                async for item in iter_with_heartbeat(
                    stream_events, interval_seconds=MODEL_HUB_STREAM_HEARTBEAT_SECONDS
                ):
                    if item is HEARTBEAT:
                        yield _PING_SSE_FRAME
                        continue
                    if hop_timer is not None:
                        hop_timer.mark("first_event")
                    streamed_chars += output_chars_of_event(item)
                    if not saw_message_delta and _is_message_delta_event(item):
                        saw_message_delta = True
                    if not saw_terminal_event and _is_message_stop_event(item):
                        if not saw_message_delta:
                            # P-042: the upstream closed the turn mid-answer with
                            # a bare message_stop (no stop reason, no final usage).
                            # Do not forward it; report a disconnect below.
                            bare_message_stop = True
                            continue
                        saw_terminal_event = True
                    if not saw_error_event and _is_error_event(item):
                        saw_error_event = True
                    # Truncation is reported as ``max_tokens`` whatever the spelling.
                    item = normalize_messages_stop_frame(item)
                    # Upstream error events forwarded untouched get the gateway
                    # verdict when they report a context overflow.
                    rewritten = rewrite_context_length_error_event(item)
                    if rewritten != item:
                        context_overflow = True
                        item = rewritten
                    yield f"data: {rewrite_sse_usage(item, model.tokens_multiplier)}\n\n"
                if hop_timer is not None:
                    hop_timer.mark("upstream_end")
                if saw_terminal_event:
                    completed = True
                elif not context_overflow and not saw_error_event:
                    # 流"体面地"自然耗尽但从未出现 message_stop：上游在中途被
                    # 截断（Claude 巨型 tool_use 实测形态）。不能再当成功收尾，
                    # 发结构化 upstream_disconnect 帧让下游重试守卫接手；usage
                    # 走断流估算修正（completed 保持 False）。
                    logger.error(
                        "provider stream exhausted without message_stop provider=%s "
                        "model=%s streamed_chars=%d bare_message_stop=%s trace_id=%s "
                        "request_id=%s",
                        model.provider.value,
                        command.model,
                        streamed_chars,
                        bare_message_stop,
                        command.trace_id,
                        command.request_id,
                    )
                    failure_code = ErrorCodeEnum.PROVIDER_UPSTREAM_DISCONNECTED.value
                    yield _stream_error_frame(
                        STREAM_ERROR_TYPE_UPSTREAM_DISCONNECT,
                        STREAM_NO_TERMINAL_EVENT_MESSAGE,
                        code=ErrorCodeEnum.PROVIDER_UPSTREAM_DISCONNECTED.value,
                        retryable=True,
                        retry_state=retry_state,
                    )
            except httpx.TimeoutException as exc:
                # Mid-stream upstream silence beyond ``timeout_ms``: surface a
                # structured error frame instead of a bare close so the desktop
                # retry guard can classify it (timeout_error marker).
                logger.error(
                    "provider stream read timeout mid-flight provider=%s model=%s "
                    "streamed_chars=%d trace_id=%s request_id=%s err=%r",
                    model.provider.value,
                    command.model,
                    streamed_chars,
                    command.trace_id,
                    command.request_id,
                    exc,
                )
                failure_code = ErrorCodeEnum.PROVIDER_READ_TIMEOUT.value
                yield _stream_error_frame(
                    STREAM_ERROR_TYPE_TIMEOUT,
                    f"upstream read timeout (silent beyond timeout_ms budget): {exc!r}",
                    code=ErrorCodeEnum.PROVIDER_READ_TIMEOUT.value,
                    retryable=True,
                    retry_state=retry_state,
                )
            except httpx.TransportError as exc:
                # Connection reset / protocol error mid-stream: also retryable
                # downstream, distinct marker for diagnostics.
                logger.error(
                    "provider stream transport error mid-flight provider=%s model=%s "
                    "streamed_chars=%d attempts=%d internal_retried=%s trace_id=%s "
                    "request_id=%s err=%r",
                    model.provider.value,
                    command.model,
                    streamed_chars,
                    retry_state.attempts,
                    retry_state.internal_retried,
                    command.trace_id,
                    command.request_id,
                    exc,
                )
                failure_code = ErrorCodeEnum.PROVIDER_UPSTREAM_DISCONNECTED.value
                yield _stream_error_frame(
                    STREAM_ERROR_TYPE_UPSTREAM_DISCONNECT,
                    f"upstream transport error mid-stream: {exc!r}",
                    code=ErrorCodeEnum.PROVIDER_UPSTREAM_DISCONNECTED.value,
                    retryable=True,
                    retry_state=retry_state,
                )
            except Exception as exc:
                # 上游 4xx/5xx 在流式下只在首次迭代时抛出，因此既绕过了上面的换 key
                # 重试循环，也不会走到 error_handlers 的错误响应分支。HTTP 200 与
                # SSE headers 此时通常已经发出，不能再改状态码；必须在流内透传规范
                # error 事件，并让生成器继续走到显式 [DONE] 终止帧。4xx 且带
                # upstream_error 时行尾追加脱敏后的 upstream_detail=（上游原文）。
                # 上下文超长在这里同样改判为 CONTEXT_LENGTH_EXCEEDED（不可重试）。
                overflow = _context_length_overflow(exc, command, model, pricing_context)
                context_overflow = overflow is not None
                failure: Exception = overflow or exc
                log_with_upstream_detail(
                    logger.error,
                    failure,
                    "provider stream failed before completion provider=%s model=%s "
                    "status_code=%s streamed_chars=%d trace_id=%s request_id=%s "
                    "err_type=%s upstream_error=%.2000s",
                    model.provider.value,
                    command.model,
                    getattr(failure, "status_code", None),
                    streamed_chars,
                    command.trace_id,
                    command.request_id,
                    type(failure).__name__,
                    str(failure),
                )
                raw_code = getattr(failure, "code", None)
                failure_code = str(getattr(raw_code, "value", raw_code) or type(failure).__name__)
                yield _stream_error_frame_for_exception(failure, retry_state=retry_state)
            finally:
                # Only the attempt whose events reached the client is billed; a
                # discarded pre-first-event attempt's sink is never read here.
                usage = retry_state.usage
                # A turn the upstream failed is not billed to the caller:
                # the row keeps the cost side with outcome=failed and no pricing
                # frame is sent. A caller's own stop / disconnect is not a failure.
                if failure_code is None and saw_error_event:
                    failure_code = _UPSTREAM_ERROR_EVENT_CODE
                upstream_failed = not completed and failure_code is not None
                failure_extra = (
                    {
                        USAGE_EXTRA_KEY_OUTCOME: USAGE_OUTCOME_FAILED,
                        USAGE_EXTRA_KEY_ERROR_CODE: failure_code,
                    }
                    if upstream_failed
                    else None
                )
                if not completed and not context_overflow:
                    # 断流 / 上游截断：output 按已转发字符估算、input 按请求侧
                    # 上下文估算补齐缺失轴，并打 stream_truncated / *_estimated
                    # 标记。OpenAI 系上游 usage 只在终帧出现，不补 input 这笔
                    # 输入侧事实会整笔流失（历史上 total=0 直接跳过落账）。
                    annotate_truncated_usage(
                        usage,
                        streamed_chars,
                        estimated_input_tokens=_estimated_context_tokens(pricing_context),
                    )
                    # 方案 A:首个可见内容前就断开时打标(input 估算或上游权威皆然);
                    # 落账照常记一行(成本侧保留),用户侧金额记 0,避免 DAB
                    # 换 key 重试时同一轮 input 向用户重复收费。
                    mark_pre_first_content_disconnect(usage, streamed_chars, completed=completed)
                usage_total = int(usage.get("total_tokens", 0))
                if usage_total > 0:

                    async def _finalize_billing() -> TextPricingComputation | None:
                        if dispatch.mcp_usage_recorded:
                            if self._text_pricing_calculator is None:
                                return None
                            # MCP 逐轮已在编排内落账,这里只算 pricing 事件金额;同样套用
                            # 方案 A,保证事件用户侧金额与非 MCP 路径口径一致。
                            mcp_billing = await self._text_pricing_calculator.compute(
                                pricing_uuid=model.pricing_uuid,
                                model_id=command.model,
                                provider=provider,
                                provider_model=model.provider_model_name,
                                usage=usage,
                                tokens_multiplier=model.tokens_multiplier,
                                tokens_price_adjustment_percent=model.tokens_price_adjustment_percent,
                                cost_token_pricing=model.cost_token_pricing,
                                at_utc=billing_at_utc,
                                request_context=pricing_context,
                            )
                            if upstream_failed:
                                return zero_user_side_billing(mcp_billing)
                            return apply_pre_first_content_waiver(mcp_billing, usage)
                        return await record_text_usage(
                            repository=self._usage_billing_repository,
                            calculator=self._text_pricing_calculator,
                            trace_id=command.trace_id,
                            request_id=command.request_id,
                            provider=provider,
                            model_id=command.model,
                            model=model,
                            usage=usage,
                            input_tokens_include_cache=messages_input_tokens_include_cache(
                                model.provider
                            ),
                            billing_at_utc=billing_at_utc,
                            pricing_context=pricing_context,
                            extra_config=failure_extra,
                            waive_user_side=upstream_failed,
                        )

                    # 客户端断开时 Starlette 通过 anyio cancel scope 取消本生成器；
                    # 在已取消的 scope 内继续 await DB 会在每个 checkpoint 再次抛
                    # CancelledError，把 asyncpg 连接留在半途（"Exception terminating
                    # connection" / SAWarning 未归还连接）。落账放到独立 task 中执行，
                    # 取消只影响等待方，不影响落账本身。
                    billing = await _run_outside_cancel_scope(
                        _finalize_billing(),
                        description=(
                            f"messages stream usage finalize trace_id={command.trace_id} "
                            f"request_id={command.request_id}"
                        ),
                    )
                if hop_timer is not None:
                    hop_timer.mark("billed")
                    logger.info(
                        "[HOP-TIMING] service=model-hub trace_id=%s request_id=%s model=%s "
                        "provider=%s upstream=%s key_attempts=%d stream_attempts=%d completed=%s "
                        "idempotency_key=%s ms: %s",
                        command.trace_id,
                        command.request_id,
                        command.model,
                        provider,
                        _messages_upstream_label(model.provider, model.runtime),
                        dispatch.key_attempts,
                        retry_state.attempts,
                        completed,
                        hop_timer.correlation_id or "-",
                        hop_timer.render(),
                    )
            pricing_data = None if upstream_failed else _pricing_response(billing)
            if pricing_data is not None:
                reconciliation = usage_reconciliation(retry_state.usage)
                if reconciliation is not None:
                    # 中断 / 估算请求不再伪装成完整成功：下游据此把该笔记为
                    # 待对账，而不是按 amount 直接结算或按 0 元忽略。
                    pricing_data[PRICING_RESPONSE_KEY_RECONCILIATION] = reconciliation
                yield f"data: {_json.dumps({_TYPE_KEY: STREAM_EVENT_TYPE_PRICING, STREAM_EVENT_TYPE_PRICING: pricing_data}, ensure_ascii=False)}\n\n"
            yield "data: [DONE]\n\n"

        return _stream_and_record()

    async def create_stream_with_explicit_provider(
        self,
        command: MessagesCreateCommand,
        *,
        model: RegisteredModel,
        credential: ProviderCredential,
    ) -> AsyncIterator[str]:
        """
        Stream a unified Messages call with request-provided routing.
        """
        messages_request = await self._build_messages_request_for_call(command, model)
        relay_context = await self._build_relay_context_for_call(command, model)

        try:
            if model.provider in OPENAI_RESPONSES_MESSAGES_PROVIDERS:
                responses_credential = credential_for_endpoint(credential, ENDPOINT_RESPONSES)
                logger.info(
                    "provider call start endpoint=test/messages stream=true "
                    "upstream=openai_responses provider=%s model=%s key_id=%s "
                    "upstream_url=%s trace_id=%s request_id=%s",
                    model.provider.value,
                    command.model,
                    responses_credential.key_id,
                    _responses_upstream_url(model.provider, responses_credential),
                    command.trace_id,
                    command.request_id,
                )
                adapter = self._provider_adapter_router.route_responses(
                    model.provider, runtime=model.runtime
                )
                responses_request = await anthropic_messages_to_openai_responses_request(
                    messages_request,
                    effort_menu=ResponsesEffortMenu.from_relay_context(relay_context),
                )
                _log_upstream_responses_reasoning(responses_request, messages_request)
                stream_result = await adapter.generate_responses_stream(
                    request=responses_request,
                    relay_context=relay_context,
                    credential=responses_credential,
                )
                stream_events = stream_openai_to_claude(stream_result.events)
            elif model.provider in MESSAGES_PROVIDERS:
                adapter = self._provider_adapter_router.route_messages(
                    model.provider, runtime=model.runtime
                )
                messages_credential = credential
                logger.info(
                    "provider call start endpoint=test/messages stream=true provider=%s "
                    "model=%s key_id=%s upstream_url=%s trace_id=%s request_id=%s",
                    model.provider.value,
                    command.model,
                    credential.key_id,
                    _messages_provider_upstream_url(model.provider, credential),
                    command.trace_id,
                    command.request_id,
                )
                stream_result = await adapter.generate_messages_stream(
                    request=messages_request,
                    relay_context=relay_context,
                    credential=messages_credential,
                )
                stream_events = stream_result.events
            elif model.provider in OPENAI_CHAT_COMPLETIONS_UNIFIED_PROVIDERS:
                messages_credential = credential
                logger.info(
                    "provider call start endpoint=test/messages stream=true "
                    "upstream=%s provider=%s model=%s key_id=%s "
                    "trace_id=%s request_id=%s",
                    _unified_messages_upstream_label(model.provider, model.runtime),
                    model.provider.value,
                    command.model,
                    credential.key_id,
                    command.trace_id,
                    command.request_id,
                )
                explicit_usage: dict[str, int] = {}
                stream_events = await stream_via_general_completions(
                    router=self._provider_adapter_router,
                    provider=model.provider,
                    messages_request=messages_request,
                    relay_context=relay_context,
                    credential=messages_credential,
                    usage_sink=explicit_usage,
                    runtime=model.runtime,
                )
            else:
                raise ProviderException(
                    message=f"unsupported provider for messages: {model.provider.value}",
                    code=ErrorCodeEnum.VALIDATION_ERROR,
                )
        except NonRetryableProviderException as exc:
            raise ProviderException(
                message=exc.message,
                code=ErrorCodeEnum(exc.code),
                status_code=exc.status_code,
                upstream_error=exc.upstream_error,
            ) from exc
        except (RetryableProviderException, httpx.HTTPError) as raw_exc:
            exc = _as_retryable_provider_exception(
                raw_exc,
                provider=model.provider.value,
                operation="messages provider call",
            )
            raise exhausted_failover_exception(exc) from exc

        async def _stream_without_recording() -> AsyncIterator[str]:
            async for item in iter_with_heartbeat(
                stream_events, interval_seconds=MODEL_HUB_STREAM_HEARTBEAT_SECONDS
            ):
                if item is HEARTBEAT:
                    yield _PING_SSE_FRAME
                    continue
                yield f"data: {item}\n\n"
            yield "data: [DONE]\n\n"

        return _stream_without_recording()

    async def _apply_prompt_cache_policy(
        self, command: MessagesCreateCommand, model: RegisteredModel
    ) -> MessagesCreateCommand:
        """Drop ``cache_control.ttl`` values the model's scope does not declare.

        The scope is the model's pool (platform) or provider instance (Lite).
        Block-level (system / messages) and top-level markers are covered. A
        dropped ``ttl`` falls back to the upstream default duration; the call
        never fails for it. Models without a declaration keep only the default.
        """
        default_only = allowed_prompt_cache_ttls(None)
        if not _has_disallowed_cache_ttl(command, default_only):
            return command
        scope = await self._prompt_cache_resolver.scope_for(
            model_id=model.model_id, api_pool_uuid=model.api_pool_uuid
        )
        pool_code = scope.label
        allowed = allowed_prompt_cache_ttls(scope.declaration)
        system, system_count = downgrade_cache_ttls(command.system, allowed=allowed)
        messages, messages_count = downgrade_cache_ttls(command.messages, allowed=allowed)
        top_level, top_level_count = downgrade_marker(command.cache_control, allowed=allowed)
        count = system_count + messages_count + top_level_count
        if not count:
            return command
        logger.info(
            "prompt cache ttl downgraded to default model=%s pool_code=%s count=%d "
            "trace_id=%s request_id=%s",
            command.model,
            pool_code,
            count,
            command.trace_id,
            command.request_id,
        )
        return replace(
            command,
            system=system,
            messages=messages,
            cache_control=dict(top_level) if top_level is not None else None,
        )

    async def _build_messages_request_for_call(
        self, command: MessagesCreateCommand, model: RegisteredModel
    ) -> MessagesRequest:
        """Apply the pool's prompt-cache policy, then build the request."""
        command = await self._apply_prompt_cache_policy(command, model)
        return self._build_messages_request(command, model)

    def _build_messages_request(
        self, command: MessagesCreateCommand, model: RegisteredModel
    ) -> MessagesRequest:
        """
        Merge command fields with model defaults into a domain messages request.

        :param command: incoming application command.
        :param model: registry entry supplying defaults for max tokens.
        :return: ``MessagesRequest`` for provider adapters.
        """
        if command.prompt_cache_key is not None:
            cache_capability = resolve_model_cache_capability(
                model.provider,
                model.provider_model_name,
            )
            if not cache_capability.supports_prompt_cache_key:
                raise ValidationException(
                    f"prompt_cache_key is not supported for model: {command.model}",
                    code=ErrorCodeEnum.VALIDATION_ERROR,
                )

        # [THINKING-TRACE] 入站统一观测点：覆盖所有 provider / 所有路径
        # （create / create_stream / explicit_provider）。只打 thinking 相关
        # 小字段 + 模型思考能力位，不打消息体/密钥，便于线上排查“桌面端到底
        # 有没有把 thinking 发过来 + 模型是否具备思考能力”。
        logger.info(
            "[THINKING-TRACE] messages inbound model=%s provider=%s stream=%s "
            "thinking=%s reasoning_effort=%s has_thinking=%s default_thinking=%s "
            "thinking_forced=%s supports_disabled=%s trace_id=%s request_id=%s",
            command.model,
            model.provider.value,
            command.stream,
            command.thinking,
            command.reasoning_effort,
            model.supports_thinking,
            model.default_thinking,
            model.thinking_forced,
            model.supports_thinking_disabled,
            command.trace_id,
            command.request_id,
        )
        marker_count = count_cache_control_markers([command.system, command.messages])
        if marker_count:
            marker_action = (
                "preserved"
                if resolve_cache_capability(model.provider).supports_block_cache_control
                else "stripped_by_protocol_bridge"
            )
            logger.info(
                "prompt cache markers provider=%s model=%s action=%s count=%d "
                "trace_id=%s request_id=%s",
                model.provider.value,
                command.model,
                marker_action,
                marker_count,
                command.trace_id,
                command.request_id,
            )
        thinking = coerce_forbidden_disabled_thinking(
            command.thinking, ThinkingCapability.from_relay_context(model)
        )
        if thinking is not command.thinking:
            logger.info(
                "[THINKING-TRACE] disabled thinking coerced to enabled model=%s "
                "thinking_forced=%s supports_disabled=%s trace_id=%s request_id=%s",
                command.model,
                model.thinking_forced,
                model.supports_thinking_disabled,
                command.trace_id,
                command.request_id,
            )
        return MessagesRequest(
            trace_id=command.trace_id,
            request_id=command.request_id,
            model=command.model,
            messages=command.messages,
            system=command.system,
            tools=command.tools,
            tool_choice=command.tool_choice,
            thinking=thinking,
            reasoning_effort=command.reasoning_effort,
            stream=command.stream,
            temperature=(command.temperature if model.supports_temperature_override else None),
            top_p=command.top_p,
            max_tokens=_bounded_max_tokens(command, model),
            stop_sequences=command.stop_sequences,
            metadata=command.metadata,
            cache_control=command.cache_control,
            prompt_cache_key=command.prompt_cache_key,
        )

    async def _build_relay_context_for_call(
        self, command: MessagesCreateCommand, model: RegisteredModel
    ) -> RelayContext:
        """Relay context plus the duration automatic cache breakpoints carry."""
        return self._build_relay_context(
            command, model, auto_cache_ttl=await self._auto_cache_ttl(model)
        )

    async def _auto_cache_ttl(self, model: RegisteredModel) -> str | None:
        """``ttl`` of automatic cache breakpoints (wire rule ``auto_cache_breakpoints``).

        The scope's declared default duration when it is not the
        protocol default; ``None`` (no ``ttl``) otherwise or when the rule is
        off, in which case the scope is not looked up.
        """
        rules = getattr(model, "wire_rules", None)
        if rules is None or not rules.auto_cache_breakpoints:
            return None
        scope = await self._prompt_cache_resolver.scope_for(
            model_id=model.model_id, api_pool_uuid=model.api_pool_uuid
        )
        declaration = scope.declaration
        if declaration is None or declaration.default == DEFAULT_PROMPT_CACHE_TTL:
            return None
        return declaration.default

    def _build_relay_context(
        self,
        command: MessagesCreateCommand,
        model: RegisteredModel,
        *,
        auto_cache_ttl: str | None = None,
    ) -> RelayContext:
        """
        Build relay metadata passed alongside each provider call.

        :param command: incoming application command (trace and model id).
        :param model: registry entry for provider routing and timeouts.
        :param auto_cache_ttl: duration of automatic cache breakpoints.
        :return: ``RelayContext`` for adapters and logging.
        """
        return RelayContext(
            trace_id=command.trace_id,
            request_id=command.request_id,
            model_id=command.model,
            provider=model.provider,
            provider_model=model.provider_model_name,
            timeout_seconds=model.timeout_seconds,
            supports_thinking=model.supports_thinking,
            supports_thinking_disabled=model.supports_thinking_disabled,
            thinking_forced=model.thinking_forced,
            default_thinking=model.default_thinking,
            thinking_efforts=list(model.thinking_efforts),
            thinking_display=model.thinking_display,
            supports_temperature=model.supports_temperature_override,
            sampling_policy=model.sampling_policy,
            tool_schema_policy=model.tool_schema_policy,
            thinking_switch=getattr(model, "thinking_switch", None),
            context_window_tokens=getattr(model, "context_window_tokens", None),
            input_tokens_estimate=_input_tokens(command),
            wire_rules=getattr(model, "wire_rules", None),
            auto_cache_ttl=auto_cache_ttl,
        )


def _validate_messages_request_for_provider(
    provider: ProviderEnum, request: MessagesRequest
) -> None:
    """Validate provider-specific Messages constraints before calling upstream."""
    if provider not in MESSAGES_PROVIDERS:
        return
    # Anthropic 直连族对 tool_use / tool_result 配对是硬约束；在本地先检查，
    # 让请求体问题以 400 INVALID_TOOL_HISTORY 暴露，而不是流内 error 帧。
    validate_tool_history(request.messages)
    # A thinking budget that does not stay below ``max_tokens`` is lowered by
    # the adapters (``max_tokens_policy.fit_thinking_budget``, P-040); only a
    # cap too small to think at all is a local 400, raised there.
