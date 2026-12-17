"""LlmRequest → OpenAI Responses create payload。

本模块只负责 payload 外壳和兼容字段过滤，所有结构性转换委托给
``messages_to_responses_converter`` 与 ``field_mapping``。

Builder 保持纯函数，无副作用。
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.models.llm_request import LlmRequest
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.providers.llm.effort_downgrade import downgrade_for_openai_gpt_5_5
from stabledge_mh.providers.llm.max_tokens_policy import put_optional_max_tokens
from stabledge_mh.providers.llm.thinking_gating import (
    RESOLUTION_DISABLED,
    ThinkingCapability,
    apply_thinking_effort,
    gate_thinking,
)

from . import messages_to_responses_converter as request_converter
from .constants import (
    ACCEPT_JSON,
    ACCEPT_SSE,
    AUTH_STYLE_AZURE_API_KEY,
    AUTHORIZATION_BEARER_PREFIX,
    CONTENT_TYPE_JSON,
    HEADER_ACCEPT,
    HEADER_AUTHORIZATION,
    HEADER_AZURE_API_KEY,
    HEADER_CONTENT_TYPE,
    REASONING_EFFORT_NONE,
    REQ_KEY_INPUT,
    REQ_KEY_INSTRUCTIONS,
    REQ_KEY_MAX_OUTPUT_TOKENS,
    REQ_KEY_METADATA,
    REQ_KEY_MODEL,
    REQ_KEY_PARALLEL_TOOL_CALLS,
    REQ_KEY_REASONING,
    REQ_KEY_RESPONSE_FORMAT,
    REQ_KEY_SEED,
    REQ_KEY_STREAM,
    REQ_KEY_TEMPERATURE,
    REQ_KEY_TOOL_CHOICE,
    REQ_KEY_TOOLS,
    REQ_KEY_TOP_P,
)
from .field_mapping import (
    build_default_reasoning_payload,
    map_tool_choice,
)

# Anthropic 原生但 Responses 不支持的字段；显式记录便于审计 / 调试。
# Builder 会把这些字段名写入 payload._ignored_fields（不向上游传递，仅供测试断言）。
ANTHROPIC_ONLY_FIELDS: frozenset[str] = frozenset(
    {"top_k", "stop_sequences", "container", "service_tier"}
)

# Responses 不支持但 LlmRequest 兼容字段中存在的 OpenAI Chat Completions 兼容项。
# 当前实现：``frequency_penalty`` / ``presence_penalty`` / ``logprobs`` / ``top_logprobs``
# 不写入 Responses payload；记录到 ignored_fields。
CHAT_COMPLETIONS_ONLY_FIELDS: frozenset[str] = frozenset(
    {"frequency_penalty", "presence_penalty", "logprobs", "top_logprobs"}
)


def build_request(request: LlmRequest, context: RelayContext) -> dict[str, Any]:
    """将 ``LlmRequest`` 构建为 OpenAI Responses API JSON 请求体。

    ``max_tokens`` 语义对齐 ``general_messages``：
      * ``None`` -> 不写该字段，由上游用自己的默认值（P-036b）
      * ``0``   -> 保留（合法的“仅预热”请求）
      * 其他正整数 -> 透传为 ``max_output_tokens``

    被静默忽略的字段会被写入 payload 内部键 ``_ignored_fields``（不发往上游，
    由 ``strip_internal_fields`` 在序列化前剥离；测试可断言其内容）。``tool_choice``
    在遇到未知 dict.type / 非 dict 非 str 时会保守降级为 ``"auto"`` 并把审计标签
    追加到 ``_ignored_fields``，避免无声吞掉客户端的非法输入。
    """
    body: dict[str, Any] = {
        REQ_KEY_MODEL: context.provider_model,
        REQ_KEY_INPUT: request_converter.messages_to_input(request.messages),
    }
    put_optional_max_tokens(body, REQ_KEY_MAX_OUTPUT_TOKENS, request.max_tokens)

    instructions = request_converter.system_to_instructions(request.system)
    if instructions is not None:
        body[REQ_KEY_INSTRUCTIONS] = instructions

    tools_payload = request_converter.tools_to_responses(request.tools)
    if tools_payload is not None:
        body[REQ_KEY_TOOLS] = tools_payload

    tool_choice_payload, tool_choice_audit = map_tool_choice(request.tool_choice)
    if tool_choice_payload is not None:
        body[REQ_KEY_TOOL_CHOICE] = tool_choice_payload

    # Phase 3 of provider-contract-alignment: gate thinking against the
    # model-level capability before deriving the OpenAI Responses
    # ``reasoning`` payload. When the gate returns
    # ``thinking_payload=None`` (vendor_default), we fall back to the
    # ``request.reasoning_effort`` path so reasoning-only models like
    # gpt-5.5 still receive their default effort.
    #
    # Caller-sovereignty contract: ``general_responses`` is the OpenAI
    # Responses baseline and MUST NOT inject a ``reasoning`` payload when
    # the caller leaves it unspecified — otherwise an explicit
    # ``thinking={"type":"disabled"}`` cannot truly disable reasoning,
    # and "caller did not request thinking" silently turns into "summary
    # is requested anyway". Reasoning-only models (e.g. gpt-5.5) still
    # reason internally; visible summaries are opt-in via the unified
    # ``thinking`` / ``reasoning_effort`` fields on ``LlmRequest``.
    capability = ThinkingCapability.from_relay_context(context)
    applied = apply_thinking_effort(
        request.thinking,
        request.reasoning_effort,
        context.thinking_efforts,
        context.provider,
    )
    thinking_decision = gate_thinking(
        applied.thinking,
        capability,
        provider_label="openai-responses",
    )
    reasoning_payload = _build_reasoning_payload_v2(
        applied.reasoning_effort,
        decision=thinking_decision,
    )
    if reasoning_payload is not None:
        body[REQ_KEY_REASONING] = reasoning_payload

    if context.supports_temperature:
        _set_if_present(body, REQ_KEY_TEMPERATURE, request.temperature)
        _set_if_present(body, REQ_KEY_TOP_P, request.top_p)
    _set_if_present(body, REQ_KEY_METADATA, request.metadata)
    _set_if_present(body, REQ_KEY_RESPONSE_FORMAT, request.response_format)
    _set_if_present(body, REQ_KEY_SEED, request.seed)

    if request.stream:
        body[REQ_KEY_STREAM] = True

    # parallel_tool_calls 默认让上游决定；当显式提供 tools 但未给 tool_choice 时
    # 不强制设置，保持上游默认。
    _ = REQ_KEY_PARALLEL_TOOL_CALLS  # 预留扩展位

    ignored = _collect_ignored_fields(request)
    if tool_choice_audit is not None:
        ignored.append(tool_choice_audit)
    if ignored:
        body["_ignored_fields"] = sorted(ignored)

    return body


def build_headers(
    context: RelayContext,
    credential: ProviderCredential,
    *,
    is_stream: bool = False,
    extra_headers: dict[str, str] | None = None,
) -> dict[str, str]:
    """构建 OpenAI Responses API 请求头，支持 Bearer 和 Azure api-key 认证。

    ``context`` 预留参数位，方便具体 provider 复制后注入 ``trace_id`` 等追踪头。
    ``extra_headers`` 允许 RelayContext / credential / model 配置注入扩展 header
    （与 ``general_completions`` / ``general_messages`` 的 build_headers 同形）。

    认证方式由 ``credential.extra_config["auth_style"]`` 控制：
    - ``"azure_api_key"``: 使用 ``api-key`` header（Azure OpenAI v1 GA）
    - 其他/缺省: 使用 ``Authorization: Bearer`` header
    """
    _ = context  # 预留扩展位

    headers: dict[str, str] = {
        HEADER_CONTENT_TYPE: CONTENT_TYPE_JSON,
        HEADER_ACCEPT: ACCEPT_SSE if is_stream else ACCEPT_JSON,
    }
    auth_style = (credential.extra_config or {}).get("auth_style", "")
    if auth_style == AUTH_STYLE_AZURE_API_KEY:
        headers[HEADER_AZURE_API_KEY] = credential.api_key
    else:
        headers[HEADER_AUTHORIZATION] = f"{AUTHORIZATION_BEARER_PREFIX}{credential.api_key}"
    if extra_headers:
        for key, value in extra_headers.items():
            if value is None:
                continue
            headers[key.lower()] = str(value)
    return headers


def strip_internal_fields(body: dict[str, Any]) -> dict[str, Any]:
    """剔除 builder 内部辅助字段，返回可上送的纯净 payload。

    本函数在 ``llm_adapter`` 真正发出 HTTP 请求前调用，避免把 ``_ignored_fields``
    等调试键泄漏到上游。
    """
    cleaned = dict(body)
    cleaned.pop("_ignored_fields", None)
    return cleaned


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------
def _set_if_present(body: dict[str, Any], key: str, value: Any) -> None:
    """仅当字段非 ``None`` 时写入 payload。"""
    if value is not None:
        body[key] = value


def _build_reasoning_payload_v2(
    effective_effort: str | None,
    *,
    decision: Any,
) -> dict[str, str] | None:
    """V2 reasoning payload builder aligned with the four-state thinking matrix.

    ``effective_effort`` is the already-resolved effort hint produced
    by :func:`app.providers.llm.thinking_gating.apply_thinking_effort`,
    which resolves the caller's ``LlmRequest.reasoning_effort`` id
    against the model's ``thinking_efforts`` menu (falling back to the
    ``is_default`` option). It is the resolved option's ``effort`` wire
    value, or ``None`` when the model exposes no effort menu.

    Contract — when the resolved option has ``wire == null`` (toggle-only
    option) or the model has no effort menu, ``effective_effort`` arrives
    as ``None`` and the builder intentionally omits the ``reasoning``
    payload so the upstream applies its model default. Stamping a
    hardcoded ``high`` in that case would violate the
    "wire:null means inject no effort field" contract.
    """

    resolution = getattr(decision, "resolution", None)
    if resolution == RESOLUTION_DISABLED:
        return build_default_reasoning_payload(REASONING_EFFORT_NONE)
    if decision.thinking_payload is None:
        return None
    effort_hint = _resolve_effort_v2(effective_effort)
    if effort_hint is None:
        return None
    return build_default_reasoning_payload(effort_hint)


def _resolve_effort_v2(request_effort: str | None) -> str | None:
    """Resolve the effort tier for the gpt-5.5 reasoning surface.

    The chosen tier is fed through :func:`downgrade_for_openai_gpt_5_5`
    so ``max`` collapses to ``high`` per §2.5. Returns ``None`` when
    no effort hint applies — the caller MUST translate that to
    "omit the reasoning payload" rather than stamping a hardcoded
    default (see :func:`_build_reasoning_payload_v2`).
    """

    if request_effort is not None:
        text = str(request_effort).strip().lower()
        if text:
            downgraded = downgrade_for_openai_gpt_5_5(text)
            if downgraded is not None:
                return downgraded
    return None


def _collect_ignored_fields(request: LlmRequest) -> list[str]:
    """收集 Builder 静默忽略的请求字段名（用于审计 / 测试）。"""
    ignored: list[str] = []
    for field_name in ANTHROPIC_ONLY_FIELDS | CHAT_COMPLETIONS_ONLY_FIELDS:
        value = getattr(request, field_name, None)
        if value is not None:
            ignored.append(field_name)
    return sorted(ignored)
