"""LlmRequest → OpenAI Chat Completions create payload。

本模块只负责 payload 外壳和兼容字段过滤，所有结构性转换委托给
``messages_to_completions_converter`` 与 ``field_mapping``。

Builder 保持纯函数，无副作用。
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.config.llm_thinking_constants import (
    THINKING_EFFORTS_WIRE_FIELD_EFFORT,
    THINKING_EFFORTS_WIRE_FIELD_REASONING_EFFORT,
    THINKING_EFFORTS_WIRE_FIELD_THINKING_BUDGET,
)
from stabledge_mh.domain.models.llm_request import LlmRequest
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.domain.models.wire_rules import MAX_TOKENS_FIELD_MAX_TOKENS, WireRules
from stabledge_mh.providers.llm.max_tokens_policy import put_optional_max_tokens
from stabledge_mh.providers.llm.sampling_policy import resolve_sampling
from stabledge_mh.providers.llm.thinking_gating import (
    RESOLUTION_DISABLED,
    ThinkingCapability,
    ThinkingEffortApplied,
    apply_thinking_effort,
    gate_thinking,
)
from stabledge_mh.providers.llm.thinking_switch_wire import apply_thinking_switch, set_path
from stabledge_mh.providers.llm.wire_rules_apply import (
    apply_thinking_extras,
    drop_request_fields,
    restrict_tool_choice,
    thinking_is_on,
)

from . import messages_to_completions_converter as request_converter
from .constants import (
    ACCEPT_JSON,
    ACCEPT_SSE,
    AUTHORIZATION_BEARER_PREFIX,
    CONTENT_TYPE_JSON,
    HEADER_ACCEPT,
    HEADER_AUTHORIZATION,
    HEADER_CONTENT_TYPE,
    REQ_KEY_FREQUENCY_PENALTY,
    REQ_KEY_LOGPROBS,
    REQ_KEY_MAX_COMPLETION_TOKENS,
    REQ_KEY_MESSAGES,
    REQ_KEY_METADATA,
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
    REQ_KEY_TOOL_CHOICE,
    REQ_KEY_TOOLS,
    REQ_KEY_TOP_LOGPROBS,
    REQ_KEY_TOP_P,
    STREAM_OPTIONS_INCLUDE_USAGE_KEY,
    TOOL_CHOICE_AUTO,
)
from .field_mapping import (
    budget_tokens_to_effort,
    map_tool_choice,
)

# Anthropic 原生但 Chat Completions 不支持的字段；显式记录便于审计 / 调试。
# Builder 会把这些字段名写入 payload._ignored_fields（不向上游传递，仅供测试断言）。
ANTHROPIC_ONLY_FIELDS: frozenset[str] = frozenset(
    {"top_k", "container", "service_tier", "cache_control", "output_config", "inference_geo"}
)


def build_request(request: LlmRequest, context: RelayContext) -> dict[str, Any]:
    """将 ``LlmRequest`` 构建为 OpenAI Chat Completions JSON 请求体。

    ``max_tokens`` 语义：
      * ``None`` -> 不写该字段，由上游用自己的默认值（P-036b）
      * ``0``    -> 保留（合法的"仅预热"请求）
      * 正整数   -> 透传为 ``max_completion_tokens``

    注：Chat Completions 新版本（含 reasoning 模型）官方推荐 ``max_completion_tokens``，
    旧 ``max_tokens`` 字段被标记为 deprecated 但仍可用。本基准统一使用新字段，
    具体 provider 复制后如需回退 deprecated 字段名，可在 builder 中覆盖。

    被静默忽略的字段会写入内部键 ``_ignored_fields``（不发往上游，由
    ``strip_internal_fields`` 在序列化前剥离；测试可断言其内容）。
    """
    # getattr: tests build stand-in contexts without the T5 field.
    rules: WireRules | None = getattr(context, "wire_rules", None)
    body: dict[str, Any] = {
        REQ_KEY_MODEL: context.provider_model,
        REQ_KEY_MESSAGES: _build_messages(request),
    }
    put_optional_max_tokens(body, _max_tokens_key(rules), request.max_tokens)

    tools_payload = request_converter.tools_to_chat_tools(
        request.tools, tool_schema_policy=context.tool_schema_policy
    )
    if tools_payload is not None:
        body[REQ_KEY_TOOLS] = tools_payload

    tool_choice_payload, tool_choice_audit = map_tool_choice(request.tool_choice)
    tool_choice_payload, restricted_audit = restrict_tool_choice(
        tool_choice_payload, rules, auto_value=TOOL_CHOICE_AUTO
    )
    if tool_choice_payload is not None:
        body[REQ_KEY_TOOL_CHOICE] = tool_choice_payload

    applied = apply_thinking_effort(
        request.thinking,
        request.reasoning_effort,
        context.thinking_efforts,
        context.provider,
    )
    thinking_decision = gate_thinking(
        applied.thinking,
        ThinkingCapability.from_relay_context(context),
        provider_label="openai-chat-completions",
    )
    # A declared switch (P-005) owns on / off: no effort guessed from a
    # budget, and nothing but ``switch.off`` once thinking is turned off.
    switch = getattr(context, "thinking_switch", None)
    switched_off = switch is not None and thinking_decision.resolution == RESOLUTION_DISABLED
    reasoning_effort, suppressed_effort = _resolve_reasoning_effort_for_chat_completions(
        request,
        gated_thinking=thinking_decision.thinking_payload,
        tools_present=tools_payload is not None and bool(tools_payload),
        effective_effort_override=applied.reasoning_effort,
        derive_from_budget=switch is None,
    )
    if (
        reasoning_effort is not None
        and rules is not None
        and not rules.reasoning_effort_passthrough
        and applied.option is None
    ):
        # No menu for the model: the upstream may not know the field at all.
        suppressed_effort = "reasoning_effort (wire_rules: no passthrough)"
        reasoning_effort = None
    if rules is not None and applied.thinking_budget is not None:
        # The menu chose a budget: it replaces the effort (the two exclude each other).
        reasoning_effort = None
    if reasoning_effort is not None and not switched_off:
        _write_effort(body, reasoning_effort, applied)
    if rules is not None and applied.thinking_budget is not None and not switched_off:
        body[THINKING_EFFORTS_WIRE_FIELD_THINKING_BUDGET] = applied.thinking_budget
    switch_audit = apply_thinking_switch(
        body,
        switch,
        thinking_decision.resolution,
        thinking_forced=bool(getattr(context, "thinking_forced", False)),
    )
    extra_audits = apply_thinking_extras(body, rules, thinking_decision.resolution)
    if rules is not None and rules.echoes_reasoning:
        body[REQ_KEY_MESSAGES] = _build_messages(
            request,
            echo_reasoning=True,
            reasoning_placeholder=rules.reasoning_placeholder_on_tool_calls
            and thinking_is_on(thinking_decision.resolution),
        )

    temperature, top_p = request.temperature, request.top_p
    if rules is not None and rules.sampling_policy_applies:
        sampling = resolve_sampling(
            context.sampling_policy,
            thinking_active=thinking_is_on(thinking_decision.resolution),
        )
        if sampling.drop_temperature:
            temperature = None
        if sampling.drop_top_p:
            top_p = None
    _set_if_present(body, REQ_KEY_TEMPERATURE, temperature)
    _set_if_present(body, REQ_KEY_TOP_P, top_p)
    _set_if_present(body, REQ_KEY_METADATA, request.metadata)
    _set_if_present(body, REQ_KEY_RESPONSE_FORMAT, request.response_format)
    _set_if_present(body, REQ_KEY_SEED, request.seed)
    _set_if_present(body, REQ_KEY_FREQUENCY_PENALTY, request.frequency_penalty)
    _set_if_present(body, REQ_KEY_PRESENCE_PENALTY, request.presence_penalty)
    _set_if_present(body, REQ_KEY_LOGPROBS, request.logprobs)
    _set_if_present(body, REQ_KEY_TOP_LOGPROBS, request.top_logprobs)

    if request.stop_sequences is not None:
        body[REQ_KEY_STOP] = list(request.stop_sequences)

    if request.stream:
        body[REQ_KEY_STREAM] = True
        # OpenAI Chat Completions streaming 默认不附 ``usage``；显式启用让 usage
        # 出现在最后一个 chunk（``choices=[]``）中，与非流式语义对齐。
        body[REQ_KEY_STREAM_OPTIONS] = {STREAM_OPTIONS_INCLUDE_USAGE_KEY: True}

    _ = REQ_KEY_PARALLEL_TOOL_CALLS  # 预留扩展位（具体 provider 复制后可启用）

    ignored = _collect_ignored_fields(request)
    if suppressed_effort is not None:
        ignored.append(suppressed_effort)
    if switch_audit is not None:
        ignored.append(switch_audit)
    if tool_choice_audit is not None:
        ignored.append(tool_choice_audit)
    if restricted_audit is not None:
        ignored.append(restricted_audit)
    ignored.extend(extra_audits)
    ignored.extend(drop_request_fields(body, rules))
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
    """构建 OpenAI Chat Completions API 请求头（始终使用 Bearer 认证）。

    ``context`` 预留参数位，方便具体 provider 复制后注入 ``trace_id`` 等追踪头。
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
    request: LlmRequest, *, echo_reasoning: bool = False, reasoning_placeholder: bool = False
) -> list[dict[str, Any]]:
    """合并 system + messages 为 Chat Completions ``messages`` 数组。"""
    system_messages = request_converter.system_to_messages(request.system)
    user_messages = request_converter.messages_to_chat_messages(
        request.messages,
        echo_reasoning=echo_reasoning,
        reasoning_placeholder=reasoning_placeholder,
    )
    return system_messages + user_messages


def _max_tokens_key(rules: WireRules | None) -> str:
    """``max_completion_tokens`` (baseline) unless the wire rules name ``max_tokens``."""
    if rules is not None and rules.max_tokens_field == MAX_TOKENS_FIELD_MAX_TOKENS:
        return MAX_TOKENS_FIELD_MAX_TOKENS
    return REQ_KEY_MAX_COMPLETION_TOKENS


def _set_if_present(body: dict[str, Any], key: str, value: Any) -> None:
    """仅当字段非 ``None`` 时写入 payload。"""
    if value is not None:
        body[key] = value


def _write_effort(body: dict[str, Any], value: str, applied: ThinkingEffortApplied) -> None:
    """Top-level ``reasoning_effort``, or the wire's own field when it names another.

    ``reasoning.effort`` goes nested; any other declared string field (for
    example a top-level ``thinking_effort``) is written at its path.
    """
    wire = applied.option.wire if applied.option is not None else None
    field = wire.field if wire is not None else None
    if field is not None and field not in _EFFORT_AS_REASONING_EFFORT:
        if set_path(body, field, value):
            return
    body[REQ_KEY_REASONING_EFFORT] = value


# Wire fields the Chat Completions body carries as top-level ``reasoning_effort``.
_EFFORT_AS_REASONING_EFFORT: frozenset[str] = frozenset(
    {
        THINKING_EFFORTS_WIRE_FIELD_EFFORT,
        THINKING_EFFORTS_WIRE_FIELD_REASONING_EFFORT,
        THINKING_EFFORTS_WIRE_FIELD_THINKING_BUDGET,
    }
)


def _resolve_reasoning_effort_for_chat_completions(
    request: LlmRequest,
    *,
    gated_thinking: dict[str, Any] | None,
    tools_present: bool,
    effective_effort_override: str | None = None,
    derive_from_budget: bool = True,
) -> tuple[str | None, str | None]:
    """根据请求字段与 tools 状态决定是否上送 ``reasoning_effort``。

    When ``effective_effort_override`` is set (from
    ``thinking_efforts`` wire), it takes priority over
    ``request.reasoning_effort``. ``derive_from_budget=False`` (a declared
    thinking switch) never guesses an effort from ``thinking`` alone:
    servers without an effort surface reject one (fields r2 §4.1).
    """
    effort_source = effective_effort_override or request.reasoning_effort
    if effort_source:
        return str(effort_source), None

    if not derive_from_budget or gated_thinking is None:
        return None, None
    if not isinstance(gated_thinking, dict):
        return None, None
    if str(gated_thinking.get("type") or "").lower() == "disabled":
        return None, None
    if not gated_thinking:
        return None, None

    budget = gated_thinking.get("budget_tokens")
    derived = (
        budget_tokens_to_effort(budget) if isinstance(budget, int) and budget > 0 else "medium"
    )
    if tools_present:
        # 与 OpenAI/Azure Chat Completions 当前行为对齐：当工具调用与 reasoning_effort
        # 同时存在时，上游 400。基准 Provider 选择"剥离 reasoning_effort、保留 tools"
        # 让请求能成功；具体 vendor 在能力声明里若支持该组合可在 builder 中覆写。
        return None, "thinking->reasoning_effort (suppressed: chat-completions tools mutex)"
    return derived, None


def _collect_ignored_fields(request: LlmRequest) -> list[str]:
    """收集 Builder 静默忽略的请求字段名（用于审计 / 测试）。"""
    ignored: list[str] = []
    for field_name in ANTHROPIC_ONLY_FIELDS:
        value = getattr(request, field_name, None)
        if value is not None:
            ignored.append(field_name)
    return sorted(ignored)
