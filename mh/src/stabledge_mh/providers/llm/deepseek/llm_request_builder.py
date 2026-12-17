"""LlmRequest → DeepSeek Chat Completions create payload。

本模块只负责 payload 外壳和兼容字段过滤：
  * 结构性转换委托 ``messages_to_completions_converter``
  * DeepSeek 专属字段（``thinking`` / ``reasoning_effort`` / ``response_format`` /
    ``user_id`` / tools count / 思考模式忽略字段审计）委托 ``extra_fields``
  * 通用映射（``tool_choice``）委托 ``field_mapping``

Builder 保持纯函数（除 ``extra_fields`` 内的 validation 异常上抛，以及 reasoning 占位
回填时的一行 INFO 日志）。
"""

from __future__ import annotations

from collections import Counter
from typing import Any

from stabledge_mh.domain.models.llm_request import LlmRequest
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.providers.llm.max_tokens_policy import put_optional_max_tokens
from stabledge_mh.providers.llm.thinking_gating import (
    ThinkingCapability,
    apply_thinking_effort,
    gate_thinking,
)

from . import extra_fields
from . import messages_to_completions_converter as request_converter
from .constants import (
    ACCEPT_JSON,
    ACCEPT_SSE,
    AUTHORIZATION_BEARER_PREFIX,
    CONTENT_TYPE_JSON,
    HEADER_ACCEPT,
    HEADER_AUTHORIZATION,
    HEADER_CONTENT_TYPE,
    MSG_KEY_REASONING_CONTENT,
    REASONING_CONTENT_PLACEHOLDER,
    REQ_KEY_FREQUENCY_PENALTY,
    REQ_KEY_LOGPROBS,
    REQ_KEY_MAX_TOKENS,
    REQ_KEY_MESSAGES,
    REQ_KEY_MODEL,
    REQ_KEY_PARALLEL_TOOL_CALLS,
    REQ_KEY_PRESENCE_PENALTY,
    REQ_KEY_REASONING_EFFORT,
    REQ_KEY_RESPONSE_FORMAT,
    REQ_KEY_SEED,
    REQ_KEY_STOP,
    REQ_KEY_STREAM,
    REQ_KEY_STREAM_OPTIONS,
    REQ_KEY_TEMPERATURE,
    REQ_KEY_THINKING,
    REQ_KEY_TOOL_CHOICE,
    REQ_KEY_TOOLS,
    REQ_KEY_TOP_LOGPROBS,
    REQ_KEY_TOP_P,
    REQ_KEY_USER_ID,
    STREAM_OPTIONS_INCLUDE_USAGE_KEY,
)
from .field_mapping import map_tool_choice
from .messages_to_completions_converter import ReasoningGap, ReasoningGapReason

logger = get_logger("model_hub.deepseek")

# Anthropic 原生但 DeepSeek Chat Completions 不支持的字段；显式记录便于审计 / 调试。
ANTHROPIC_ONLY_FIELDS: frozenset[str] = frozenset(
    {
        "top_k",
        "container",
        "service_tier",
        "cache_control",
        "output_config",
        "inference_geo",
    }
)


def build_request(request: LlmRequest, context: RelayContext) -> dict[str, Any]:
    """将 ``LlmRequest`` 构建为 DeepSeek Chat Completions JSON 请求体。

    ``max_tokens`` 语义：
      * ``None`` -> 不写该字段，由上游用自己的默认值（P-036b）
      * ``0``    -> 保留（合法的"仅预热"请求）
      * 正整数   -> 透传为 ``max_tokens``

    DeepSeek ``docs/1.Your First API Call.md`` curl 示例使用 OpenAI 旧字段
    ``max_tokens``，不接受新版 ``max_completion_tokens``，与 ``general_completions``
    / Moonshot 不同。

    被静默忽略的字段会写入内部键 ``_ignored_fields``（不发往上游，由
    ``strip_internal_fields`` 在序列化前剥离；测试可断言其内容）。
    """
    chat_messages, reasoning_gaps = _build_messages(request)
    body: dict[str, Any] = {
        REQ_KEY_MODEL: context.provider_model,
        REQ_KEY_MESSAGES: chat_messages,
    }
    put_optional_max_tokens(body, REQ_KEY_MAX_TOKENS, request.max_tokens)

    tools_payload = request_converter.tools_to_chat_tools(
        request.tools, tool_schema_policy=context.tool_schema_policy
    )
    extra_fields.enforce_tools_limit(tools_payload)
    if tools_payload is not None:
        body[REQ_KEY_TOOLS] = tools_payload

    tool_choice_payload, tool_choice_audit = map_tool_choice(request.tool_choice)
    if tool_choice_payload is not None:
        body[REQ_KEY_TOOL_CHOICE] = tool_choice_payload

    _set_if_present(body, REQ_KEY_TEMPERATURE, request.temperature)
    _set_if_present(body, REQ_KEY_TOP_P, request.top_p)
    _set_if_present(body, REQ_KEY_SEED, request.seed)
    _set_if_present(body, REQ_KEY_FREQUENCY_PENALTY, request.frequency_penalty)
    _set_if_present(body, REQ_KEY_PRESENCE_PENALTY, request.presence_penalty)
    _set_if_present(body, REQ_KEY_LOGPROBS, request.logprobs)
    _set_if_present(body, REQ_KEY_TOP_LOGPROBS, request.top_logprobs)

    if request.stop_sequences is not None:
        body[REQ_KEY_STOP] = list(request.stop_sequences)

    if request.stream:
        body[REQ_KEY_STREAM] = True
        # DeepSeek ``docs/Completions/1.Thinking Mode.md`` streaming sample 显式
        # 使用 ``include_usage`` 让 usage 出现在 ``data: [DONE]`` 之前的尾 chunk。
        body[REQ_KEY_STREAM_OPTIONS] = {STREAM_OPTIONS_INCLUDE_USAGE_KEY: True}

    audit: list[str] = []
    audit.extend(_apply_deepseek_extensions(body, request, context))
    _backfill_reasoning_placeholders(body, reasoning_gaps, context)
    if tool_choice_audit is not None:
        audit.append(tool_choice_audit)
    audit.extend(_collect_ignored_fields(request))
    if audit:
        body["_ignored_fields"] = sorted(set(audit))

    _ = REQ_KEY_PARALLEL_TOOL_CALLS  # 预留扩展位（后续 PR 启用，详见 fix_log）

    return body


def build_headers(
    context: RelayContext,
    credential: ProviderCredential,
    *,
    is_stream: bool = False,
    extra_headers: dict[str, str] | None = None,
) -> dict[str, str]:
    """构建 DeepSeek Chat Completions 请求头（始终使用 Bearer 认证）。

    ``context`` 预留参数位，方便注入 ``trace_id`` 等追踪头。
    ``extra_headers`` 允许 RelayContext / credential / model 配置注入扩展 header。
    """
    _ = context  # 预留扩展位

    headers: dict[str, str] = {
        HEADER_CONTENT_TYPE: CONTENT_TYPE_JSON,
        HEADER_ACCEPT: ACCEPT_SSE if is_stream else ACCEPT_JSON,
        HEADER_AUTHORIZATION: f"{AUTHORIZATION_BEARER_PREFIX}{credential.api_key}",
    }
    if extra_headers:
        for key, value in extra_headers.items():
            if value is None:
                continue
            headers[key.lower()] = str(value)
    return headers


def strip_internal_fields(body: dict[str, Any]) -> dict[str, Any]:
    """剔除 builder 内部辅助字段，返回可上送的纯净 payload。"""
    cleaned = dict(body)
    cleaned.pop("_ignored_fields", None)
    return cleaned


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------
def _build_messages(
    request: LlmRequest,
) -> tuple[list[dict[str, Any]], list[ReasoningGap]]:
    """合并 system + messages 为 Chat Completions ``messages`` 数组。

    同时返回缺非空 ``reasoning_content`` 的 assistant tool-call 轮次，供
    :func:`_backfill_reasoning_placeholders` 按最终 thinking 开关决定是否回填。
    """
    system_messages = request_converter.system_to_messages(request.system)
    conversion = request_converter.messages_to_chat_messages_with_gaps(request.messages)
    return system_messages + conversion.messages, conversion.reasoning_gaps


def _backfill_reasoning_placeholders(
    body: dict[str, Any],
    reasoning_gaps: list[ReasoningGap],
    context: RelayContext,
) -> None:
    """思考模式下，给缺 ``reasoning_content`` 的 assistant tool-call 轮次回填占位文本。

    DeepSeek 思考模式要求带 ``tool_calls`` 的历史 assistant 消息在后续所有请求中
    都携带 ``reasoning_content``，否则上游 400（``docs/Completions/1.Thinking
    Mode.md`` "Key Rules"）。历史里拿不到真实 reasoning 时（无 thinking / thinking
    为空 / 只有 redacted_thinking）用 ``REASONING_CONTENT_PLACEHOLDER`` 补位。

    思考开关以 ``_apply_deepseek_extensions`` 写进 body 的 ``thinking`` 为准
    （见 :func:`extra_fields.is_thinking_mode_enabled`）；关闭时不做任何改动。
    不带 ``tool_calls`` 的 assistant 消息不会出现在 ``reasoning_gaps`` 中。
    日志只记条数、原因分布、模型与 trace/request id，不记任何文本。
    """
    if not reasoning_gaps:
        return
    if not extra_fields.is_thinking_mode_enabled(body.get(REQ_KEY_THINKING)):
        return
    reason_counts: Counter[ReasoningGapReason] = Counter()
    for gap in reasoning_gaps:
        gap.message[MSG_KEY_REASONING_CONTENT] = REASONING_CONTENT_PLACEHOLDER
        reason_counts[gap.reason] += 1
    logger.info(
        "reasoning_content placeholder backfilled count=%s "
        "no_thinking=%s empty_thinking=%s redacted_thinking_only=%s "
        "model=%s trace_id=%s request_id=%s",
        len(reasoning_gaps),
        reason_counts[ReasoningGapReason.NO_THINKING],
        reason_counts[ReasoningGapReason.EMPTY_THINKING],
        reason_counts[ReasoningGapReason.REDACTED_THINKING_ONLY],
        context.provider_model,
        context.trace_id,
        context.request_id,
    )


def _set_if_present(body: dict[str, Any], key: str, value: Any) -> None:
    """仅当字段非 ``None`` 时写入 payload。"""
    if value is not None:
        body[key] = value


def _apply_deepseek_extensions(
    body: dict[str, Any],
    request: LlmRequest,
    context: RelayContext,
) -> list[str]:
    """把 DeepSeek 专属顶层字段写入 body，并收集审计标签。

    顺序：
      1. 模型层 thinking 三态 gating（``thinking_gating.gate_thinking``）；
         DeepSeek thinking 模型为 reasoning-only，``thinking_forced=true``，
         任何 ``{"type":"disabled"}`` 都会在 gate 抛
         ``NonRetryableProviderException`` 直接拒绝。
      2. 通过 gate 的 thinking → DeepSeek 顶层 ``thinking`` + 派生 effort。
    """
    audit: list[str] = []

    applied = apply_thinking_effort(
        request.thinking,
        request.reasoning_effort,
        context.thinking_efforts,
        context.provider,
    )
    audit.extend(applied.audit)
    decision = gate_thinking(
        applied.thinking,
        ThinkingCapability.from_relay_context(context),
        provider_label="deepseek",
    )
    audit.extend(decision.audit)
    thinking_payload: dict[str, Any] | None = None
    derived_effort: str | None = None
    if decision.thinking_payload is not None:
        thinking_payload, derived_effort, thinking_audit = extra_fields.normalize_thinking(
            decision.thinking_payload
        )
        audit.extend(thinking_audit)
    if thinking_payload is not None:
        body[REQ_KEY_THINKING] = thinking_payload

    effort_value, effort_audit = extra_fields.resolve_reasoning_effort(
        applied.reasoning_effort,
        derived_effort,
    )
    audit.extend(effort_audit)
    if effort_value is not None:
        body[REQ_KEY_REASONING_EFFORT] = effort_value

    response_format_payload, rf_audit = extra_fields.normalize_response_format(
        request.response_format
    )
    audit.extend(rf_audit)
    if response_format_payload is not None:
        body[REQ_KEY_RESPONSE_FORMAT] = response_format_payload

    user_id_value, user_id_audit = extra_fields.normalize_user_id(request.metadata)
    audit.extend(user_id_audit)
    if user_id_value is not None:
        body[REQ_KEY_USER_ID] = user_id_value

    audit.extend(
        extra_fields.collect_thinking_mode_ignored_fields(
            thinking_payload,
            request_temperature=request.temperature,
            request_top_p=request.top_p,
            request_presence_penalty=request.presence_penalty,
            request_frequency_penalty=request.frequency_penalty,
        )
    )

    return audit


def _collect_ignored_fields(request: LlmRequest) -> list[str]:
    """收集 Builder 静默忽略的请求字段名（Anthropic 专属字段）。"""
    ignored: list[str] = []
    for field_name in ANTHROPIC_ONLY_FIELDS:
        value = getattr(request, field_name, None)
        if value is not None:
            ignored.append(field_name)
    return sorted(ignored)
