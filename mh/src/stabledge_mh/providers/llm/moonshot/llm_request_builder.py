"""LlmRequest → Moonshot Chat Completions create payload。

本模块只负责 payload 外壳和兼容字段过滤：
  * 结构性转换委托 ``messages_to_completions_converter``
  * Kimi 专属字段（``thinking`` / ``response_format`` / ``prompt_cache_key`` /
    ``safety_identifier`` / tools count）委托 ``extra_fields``
  * 通用映射（``tool_choice``）委托 ``field_mapping``

Builder 保持纯函数（除 ``extra_fields`` 内的 validation 异常上抛）。
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.models.llm_request import LlmRequest
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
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
    KIMI_K3_FAMILY_REASONING_EFFORTS,
    KIMI_K3_REASONING_EFFORT,
    REQ_KEY_FREQUENCY_PENALTY,
    REQ_KEY_MAX_COMPLETION_TOKENS,
    REQ_KEY_MESSAGES,
    REQ_KEY_MODEL,
    REQ_KEY_PRESENCE_PENALTY,
    REQ_KEY_PROMPT_CACHE_KEY,
    REQ_KEY_REASONING_EFFORT,
    REQ_KEY_RESPONSE_FORMAT,
    REQ_KEY_SAFETY_IDENTIFIER,
    REQ_KEY_SEED,
    REQ_KEY_STOP,
    REQ_KEY_STREAM,
    REQ_KEY_STREAM_OPTIONS,
    REQ_KEY_TEMPERATURE,
    REQ_KEY_THINKING,
    REQ_KEY_TOOL_CHOICE,
    REQ_KEY_TOOLS,
    REQ_KEY_TOP_P,
    STREAM_OPTIONS_INCLUDE_USAGE_KEY,
)
from .field_mapping import map_tool_choice

# Anthropic 原生但 Moonshot Chat Completions 不支持的字段；显式记录便于审计 / 调试。
ANTHROPIC_ONLY_FIELDS: frozenset[str] = frozenset(
    {"top_k", "container", "service_tier", "cache_control", "output_config", "inference_geo"}
)
# LlmRequest 上不属于 Moonshot 协议的字段（OpenAI Responses 范畴），统一审计。
NON_MOONSHOT_FIELDS: frozenset[str] = frozenset({"logprobs", "top_logprobs"})


def build_request(request: LlmRequest, context: RelayContext) -> dict[str, Any]:
    """将 ``LlmRequest`` 构建为 Moonshot Chat Completions JSON 请求体。

    ``max_tokens`` 语义：
      * ``None`` -> 不写该字段，由上游用自己的默认值（P-036b）
      * ``0``    -> 保留（合法的"仅预热"请求）
      * 正整数   -> 透传为 ``max_completion_tokens``（Moonshot 推荐字段；
        Moonshot ``docs/6.Chat`` 将 ``max_tokens`` 标 deprecated）

    被静默忽略的字段会写入内部键 ``_ignored_fields``（不发往上游，由
    ``strip_internal_fields`` 在序列化前剥离；测试可断言其内容）。
    """
    chat_messages = _build_messages(request)
    body: dict[str, Any] = {
        REQ_KEY_MODEL: context.provider_model,
        REQ_KEY_MESSAGES: chat_messages,
    }
    put_optional_max_tokens(body, REQ_KEY_MAX_COMPLETION_TOKENS, request.max_tokens)

    tools_payload = request_converter.tools_to_chat_tools(
        request.tools, tool_schema_policy=context.tool_schema_policy
    )
    extra_fields.enforce_tools_limit(tools_payload)
    if tools_payload is not None:
        body[REQ_KEY_TOOLS] = tools_payload

    tool_choice_payload, tool_choice_audit = map_tool_choice(request.tool_choice)
    if tool_choice_payload is not None:
        body[REQ_KEY_TOOL_CHOICE] = tool_choice_payload

    audit: list[str] = []
    k3_efforts = _k3_family_efforts(context)
    if k3_efforts is not None:
        audit.extend(_audit_k3_fixed_sampling_fields(request, context))
    else:
        _set_if_present(body, REQ_KEY_TEMPERATURE, request.temperature)
        _set_if_present(body, REQ_KEY_TOP_P, request.top_p)
        _set_if_present(body, REQ_KEY_FREQUENCY_PENALTY, request.frequency_penalty)
        _set_if_present(body, REQ_KEY_PRESENCE_PENALTY, request.presence_penalty)
    _set_if_present(body, REQ_KEY_SEED, request.seed)

    if request.stop_sequences is not None:
        body[REQ_KEY_STOP] = list(request.stop_sequences)

    if request.stream:
        body[REQ_KEY_STREAM] = True
        # Moonshot ``docs/6.Chat`` stream_options.include_usage 在 ``data: [DONE]``
        # 前发送含 usage 的 chunk（choices=[]），与计费链路对齐必须显式启用。
        body[REQ_KEY_STREAM_OPTIONS] = {STREAM_OPTIONS_INCLUDE_USAGE_KEY: True}

    audit.extend(_apply_moonshot_extensions(body, request, chat_messages, context))
    if tool_choice_audit is not None:
        audit.append(tool_choice_audit)
    audit.extend(_collect_ignored_fields(request, context))
    if audit:
        body["_ignored_fields"] = sorted(set(audit))

    return body


def build_headers(
    context: RelayContext,
    credential: ProviderCredential,
    *,
    is_stream: bool = False,
    extra_headers: dict[str, str] | None = None,
) -> dict[str, str]:
    """构建 Moonshot Chat Completions 请求头（始终使用 Bearer 认证）。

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
def _build_messages(request: LlmRequest) -> list[dict[str, Any]]:
    """合并 system + messages 为 Chat Completions ``messages`` 数组。"""
    system_messages = request_converter.system_to_messages(request.system)
    user_messages = request_converter.messages_to_chat_messages(request.messages)
    return system_messages + user_messages


def _set_if_present(body: dict[str, Any], key: str, value: Any) -> None:
    """仅当字段非 ``None`` 时写入 payload。"""
    if value is not None:
        body[key] = value


def _apply_moonshot_extensions(
    body: dict[str, Any],
    request: LlmRequest,
    chat_messages: list[dict[str, Any]],
    context: RelayContext,
) -> list[str]:
    """把 Moonshot 专属顶层字段写入 body，并收集审计标签。

    顺序：
      1. 模型层 thinking 三态 gating（``thinking_gating.gate_thinking``）
      2. 通过 gate 的 thinking → Moonshot 顶层 ``thinking`` 对象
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
        provider_label="moonshot",
    )
    audit.extend(decision.audit)
    k3_efforts = _k3_family_efforts(context)
    if k3_efforts is not None:
        model_name = context.provider_model.strip().lower()
        requested = (
            str(applied.reasoning_effort).strip().lower()
            if applied.reasoning_effort is not None
            else None
        )
        effort = requested if requested in k3_efforts else KIMI_K3_REASONING_EFFORT
        body[REQ_KEY_REASONING_EFFORT] = effort
        if decision.thinking_payload is not None:
            audit.append(f"thinking (stripped: {model_name} always thinks; use reasoning_effort)")
        if requested is not None and requested != effort:
            audit.append(
                "reasoning_effort "
                f"({requested}→{effort}: {model_name} supports {'/'.join(k3_efforts)})"
            )
    elif decision.thinking_payload is not None:
        thinking_payload, thinking_audit = extra_fields.normalize_thinking(
            decision.thinking_payload
        )
        audit.extend(thinking_audit)
        if thinking_payload is not None:
            body[REQ_KEY_THINKING] = thinking_payload

    response_format_payload, rf_audit = extra_fields.normalize_response_format(
        request.response_format,
        chat_messages=chat_messages,
    )
    audit.extend(rf_audit)
    if response_format_payload is not None:
        body[REQ_KEY_RESPONSE_FORMAT] = response_format_payload

    # ``prompt_cache_key`` 以 LlmRequest 顶层字段为准（/v1/messages 契约字段），
    # ``request.metadata`` 仅作旧调用方回退；``safety_identifier`` 只认 metadata。
    metadata = request.metadata if isinstance(request.metadata, dict) else {}
    cache_key_payload, cache_key_audit = extra_fields.normalize_string_field(
        request.prompt_cache_key or metadata.get("prompt_cache_key"),
        "prompt_cache_key",
    )
    audit.extend(cache_key_audit)
    if cache_key_payload is not None:
        body[REQ_KEY_PROMPT_CACHE_KEY] = cache_key_payload

    safety_payload, safety_audit = extra_fields.normalize_string_field(
        metadata.get("safety_identifier"),
        "safety_identifier",
    )
    audit.extend(safety_audit)
    if safety_payload is not None:
        body[REQ_KEY_SAFETY_IDENTIFIER] = safety_payload

    return audit


def _collect_ignored_fields(
    request: LlmRequest,
    context: RelayContext,
) -> list[str]:
    """收集 Builder 静默忽略的请求字段名（Anthropic + Responses 专属）。"""
    ignored: list[str] = []
    for field_name in ANTHROPIC_ONLY_FIELDS | NON_MOONSHOT_FIELDS:
        value = getattr(request, field_name, None)
        if value is not None:
            ignored.append(field_name)
    if _k3_family_efforts(context) is None and request.reasoning_effort is not None:
        ignored.append("reasoning_effort")
    return sorted(ignored)


def _k3_family_efforts(context: RelayContext) -> tuple[str, ...] | None:
    return KIMI_K3_FAMILY_REASONING_EFFORTS.get(context.provider_model.strip().lower())


def _audit_k3_fixed_sampling_fields(request: LlmRequest, context: RelayContext) -> list[str]:
    """K3-family sampling values are fixed upstream and should not be emitted."""

    model_name = context.provider_model.strip().lower()
    audit: list[str] = []
    for field_name in (
        "temperature",
        "top_p",
        "frequency_penalty",
        "presence_penalty",
    ):
        if getattr(request, field_name, None) is not None:
            audit.append(f"{field_name} (stripped: {model_name} fixed sampling value)")
    return audit
