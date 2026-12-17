"""LlmRequest → Anthropic Messages API payload（1:1 直透型 Builder）。

因为统一 Domain Model 本身就以 Messages API 为基准，所以本 Builder
的核心工作是：
  * 过滤 ``None`` 字段
  * 剥离内部追踪字段（trace_id / request_id 等）
  * 根据凭据 ``anthropic_api_auth`` 生成 auth header
  * 根据流式开关切换 ``accept`` header

所有字面量统一在 ``constants.py`` 内声明。Builder 本身保持纯函数（副作用只有日志：
非 assistant 消息里出现 thinking 时打一条 WARNING，只记角色和块数；自动打了缓存
断点时打一条 INFO，只记个数）。
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.application.converters.thinking_history import log_unexpected_thinking_drops
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.models.llm_request import LlmRequest
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.domain.models.wire_rules import (
    THINKING_TYPE_DISABLED,
    THINKING_TYPE_ENABLED,
    WireRules,
)
from stabledge_mh.providers.llm.anthropic.thinking_history import (
    drop_non_assistant_thinking,
    sanitize_thinking_history,
)
from stabledge_mh.providers.llm.anthropic.tool_schema import (
    normalize_anthropic_tool_choice,
    normalize_anthropic_tools,
)
from stabledge_mh.providers.llm.cache_breakpoints import (
    apply_cache_breakpoints_to_body,
    log_auto_breakpoints,
)
from stabledge_mh.providers.llm.effort_downgrade import downgrade_for_anthropic_sonnet_4_6
from stabledge_mh.providers.llm.max_tokens_policy import fit_thinking_budget, required_max_tokens
from stabledge_mh.providers.llm.sampling_policy import (
    enforce_temperature_top_p_exclusivity,
    resolve_sampling,
)
from stabledge_mh.providers.llm.thinking_gating import (
    RESOLUTION_ADAPTIVE,
    RESOLUTION_DISABLED,
    RESOLUTION_ENABLED,
    ThinkingCapability,
    ThinkingDecision,
    apply_thinking_display,
    apply_thinking_effort,
    gate_thinking,
    normalize_disabled_for_claude,
    normalize_enabled_to_adaptive,
    resolve_anthropic_thinking_display,
    resolve_menu_authoritative_effort,
)
from stabledge_mh.providers.llm.wire_rules_apply import drop_request_fields, restrict_tool_choice

from .constants import (
    ACCEPT_JSON,
    ACCEPT_SSE,
    AUTH_STYLE_BEARER,
    AUTHORIZATION_BEARER_PREFIX,
    BODY_KEY_CACHE_CONTROL,
    BODY_KEY_CONTAINER,
    BODY_KEY_INFERENCE_GEO,
    BODY_KEY_MAX_TOKENS,
    BODY_KEY_MESSAGES,
    BODY_KEY_METADATA,
    BODY_KEY_MODEL,
    BODY_KEY_OUTPUT_CONFIG,
    BODY_KEY_SERVICE_TIER,
    BODY_KEY_STOP_SEQUENCES,
    BODY_KEY_STREAM,
    BODY_KEY_SYSTEM,
    BODY_KEY_TEMPERATURE,
    BODY_KEY_THINKING,
    BODY_KEY_TOOL_CHOICE,
    BODY_KEY_TOOLS,
    BODY_KEY_TOP_K,
    BODY_KEY_TOP_P,
    CONTENT_TYPE_JSON,
    DEFAULT_ANTHROPIC_VERSION,
    HEADER_ACCEPT,
    HEADER_ANTHROPIC_VERSION,
    HEADER_AUTHORIZATION,
    HEADER_CONTENT_TYPE,
    HEADER_X_API_KEY,
    OUTPUT_CONFIG_KEY_EFFORT,
    THINKING_TYPE_ADAPTIVE,
)

_REQUEST_AUDIT_KEY = "_ignored_fields"
_THINKING_KEY_TYPE = "type"
_NON_FORCED_TOOL_CHOICE_TYPES = frozenset({"auto", "none"})


def build_request(request: LlmRequest, context: RelayContext) -> dict[str, Any]:
    """将 ``LlmRequest`` 构建为 Anthropic Messages API JSON 请求体。

    返回可直接 JSON 序列化的 dict，不包含内部追踪字段。

    ``max_tokens`` 语义对齐 API 规范：
      * ``None`` -> 协议必填：取上下文窗口的一半，窗口未知按估算值（P-040，见 ``max_tokens_policy``）；
        思考计入总量，``budget_tokens`` 不小于它时压到它下面
      * ``0``   -> 保留（用于仅预热 prompt cache，不生成 token）
      * 其他正整数 -> 透传
    """
    audit: list[str] = []
    # getattr: tests build stand-in contexts without the T5 field.
    rules: WireRules | None = getattr(context, "wire_rules", None)
    # 协议规则（所有 provider）：非 assistant 消息里的 thinking / redacted_thinking
    # 一律丢弃，否则上游会以 400 拒绝整次调用。签名相关的清洗仍只在下方分支里做。
    messages, misplaced_by_role = drop_non_assistant_thinking(request.messages)
    log_unexpected_thinking_drops(
        misplaced_by_role,
        target="anthropic_messages",
        model=request.model,
        trace_id=request.trace_id,
        request_id=request.request_id,
    )
    tools = request.tools
    tool_choice = request.tool_choice
    if context.provider is ProviderEnum.SIMPLETEST_MESSAGES:
        messages, history_report = sanitize_thinking_history(messages)
        if history_report.changed:
            audit.append(
                "messages.thinking (dropped: unsigned="
                f"{history_report.dropped_unsigned_blocks} misplaced="
                f"{history_report.dropped_misplaced_blocks} empty_messages="
                f"{history_report.dropped_empty_messages})"
            )
        tools = normalize_anthropic_tools(tools)
        tool_choice = normalize_anthropic_tool_choice(tool_choice)
    elif rules is not None and rules.strict_tool_schemas:
        # Wire rule: the upstream rejects root combinators in input_schema.
        tools = normalize_anthropic_tools(tools)
        tool_choice = normalize_anthropic_tool_choice(tool_choice)

    body: dict[str, Any] = {
        BODY_KEY_MODEL: context.provider_model,
        BODY_KEY_MESSAGES: messages,
        BODY_KEY_MAX_TOKENS: required_max_tokens(
            request.max_tokens, context.context_window_tokens, context.input_tokens_estimate
        ),
    }

    _set_if_present(body, BODY_KEY_SYSTEM, request.system)
    _set_if_present(body, BODY_KEY_TOOLS, tools)
    tool_choice, restricted_audit = restrict_tool_choice(
        tool_choice, rules, auto_value={"type": "auto"}
    )
    if restricted_audit is not None:
        audit.append(restricted_audit)
    _set_if_present(body, BODY_KEY_TOOL_CHOICE, tool_choice)
    # Phase 3 of provider-contract-alignment: gate thinking against the
    # model-level capability before forwarding upstream. ``general_messages``
    # is a 1:1 transparent proxy, so the gate runs here exactly once.
    #
    # Caller-sovereignty contract: ``general_messages`` is the Anthropic
    # Messages baseline and MUST NOT inject a ``thinking`` payload when
    # the caller leaves it unspecified. The ``thinking`` field on
    # ``LlmRequest`` is the unified switch (Anthropic-shaped:
    # ``{"type":"enabled"|"disabled", ...}``); upstream callers retain
    # full freedom — set it to enable, set ``disabled`` to force off,
    # leave ``None`` to honour the vendor default.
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
        provider_label="anthropic-compat",
    )
    # Claude channels disable manual ``enabled`` wholesale: rewrite to
    # adaptive (deprecated on 4.6, returns 400 on Opus 4.7+).
    thinking_decision = normalize_enabled_to_adaptive(thinking_decision, context.provider)
    thinking_decision = normalize_disabled_for_claude(
        thinking_decision, context.provider, context.provider_model
    )
    if rules is not None and rules.thinking_types is not None:
        thinking_decision = _fit_thinking_types(thinking_decision, rules.thinking_types)
    thinking_active = thinking_decision.resolution in (
        RESOLUTION_ADAPTIVE,
        RESOLUTION_ENABLED,
    )
    tool_choice_audit = _drop_simpletest_forced_tool_choice(
        body,
        provider=context.provider,
        thinking_active=thinking_active,
    )
    if tool_choice_audit is not None:
        audit.append(tool_choice_audit)
    output_config_effort_override: str | None = None
    if thinking_decision.thinking_payload is not None:
        thinking_payload = thinking_decision.thinking_payload
        if thinking_active:
            display = resolve_anthropic_thinking_display(context.thinking_display)
            thinking_payload = apply_thinking_display(thinking_payload, display)
        body[BODY_KEY_THINKING] = fit_thinking_budget(thinking_payload, body[BODY_KEY_MAX_TOKENS])
        if thinking_decision.resolution == RESOLUTION_ADAPTIVE and applied.reasoning_effort:
            output_config_effort_override = resolve_menu_authoritative_effort(
                applied, downgrade_for_anthropic_sonnet_4_6
            )
    if (
        output_config_effort_override is None
        and rules is not None
        and rules.effort_without_explicit_thinking
        and applied.reasoning_effort
        and applied.option is not None
        and thinking_decision.resolution != RESOLUTION_DISABLED
        and (thinking_active or context.thinking_forced or context.default_thinking)
    ):
        # Thinking on by default or forced: the menu effort still applies.
        output_config_effort_override = applied.reasoning_effort
    # Gate sampling parameters by the model's sampling policy + resolved
    # thinking state, then enforce Anthropic's temperature-XOR-top_p rule.
    sampling_rule = resolve_sampling(context.sampling_policy, thinking_active=thinking_active)
    temperature = sampling_rule.filter_temperature(request.temperature)
    top_p = sampling_rule.filter_top_p(request.top_p)
    top_k = sampling_rule.filter_top_k(request.top_k)
    temperature, top_p = enforce_temperature_top_p_exclusivity(temperature, top_p)
    _set_if_present(body, BODY_KEY_TEMPERATURE, temperature)
    _set_if_present(body, BODY_KEY_TOP_P, top_p)
    _set_if_present(body, BODY_KEY_TOP_K, top_k)
    _set_if_present(body, BODY_KEY_STOP_SEQUENCES, request.stop_sequences)
    _set_if_present(body, BODY_KEY_METADATA, request.metadata)
    _set_if_present(body, BODY_KEY_SERVICE_TIER, request.service_tier)
    _set_if_present(body, BODY_KEY_CONTAINER, request.container)
    _set_if_present(body, BODY_KEY_CACHE_CONTROL, request.cache_control)
    if rules is not None and rules.auto_cache_breakpoints:
        # Wire rule: the upstream caches only marked prefixes.
        ttl = getattr(context, "auto_cache_ttl", None)
        log_auto_breakpoints(
            added=apply_cache_breakpoints_to_body(body, ttl),
            model=request.model,
            ttl=ttl,
            trace_id=request.trace_id,
            request_id=request.request_id,
        )
    if request.output_config is not None or output_config_effort_override is not None:
        merged = dict(request.output_config) if request.output_config else {}
        if output_config_effort_override is not None:
            merged[OUTPUT_CONFIG_KEY_EFFORT] = output_config_effort_override
        if merged:
            body[BODY_KEY_OUTPUT_CONFIG] = merged
    _set_if_present(body, BODY_KEY_INFERENCE_GEO, request.inference_geo)

    if request.stream:
        body[BODY_KEY_STREAM] = True

    audit.extend(drop_request_fields(body, rules))
    if audit:
        body[_REQUEST_AUDIT_KEY] = audit
    return body


def _fit_thinking_types(decision: ThinkingDecision, types: tuple[str, ...]) -> ThinkingDecision:
    """Map the outgoing ``thinking.type`` onto the declared vocabulary (wire rule).

    ``enabled`` and ``adaptive`` stand in for each other; an off value the
    upstream does not know becomes ``disabled`` or, failing that, no field.
    """
    payload = decision.thinking_payload
    if not isinstance(payload, dict):
        return decision
    current = str(payload.get(_THINKING_KEY_TYPE) or "")
    if current in types:
        return decision
    if decision.resolution == RESOLUTION_DISABLED:
        if THINKING_TYPE_DISABLED in types:
            new_payload: dict[str, Any] | None = {_THINKING_KEY_TYPE: THINKING_TYPE_DISABLED}
        else:
            new_payload = None
        resolution = RESOLUTION_DISABLED
    elif THINKING_TYPE_ADAPTIVE in types:
        new_payload, resolution = {_THINKING_KEY_TYPE: THINKING_TYPE_ADAPTIVE}, RESOLUTION_ADAPTIVE
    elif THINKING_TYPE_ENABLED in types:
        new_payload, resolution = {_THINKING_KEY_TYPE: THINKING_TYPE_ENABLED}, RESOLUTION_ENABLED
    else:
        new_payload, resolution = None, decision.resolution
    target = new_payload[_THINKING_KEY_TYPE] if new_payload else "omitted"
    return ThinkingDecision(
        resolution=resolution,
        thinking_payload=new_payload,
        audit=[*decision.audit, f"thinking.type {current}->{target} (wire_rules: thinking_types)"],
    )


def pop_request_audit(body: dict[str, Any]) -> list[str]:
    """Remove and return internal request-rewrite audit tags."""
    raw = body.pop(_REQUEST_AUDIT_KEY, [])
    if not isinstance(raw, list):
        return []
    return [str(item) for item in raw if isinstance(item, str) and item]


def _drop_simpletest_forced_tool_choice(
    body: dict[str, Any],
    *,
    provider: ProviderEnum,
    thinking_active: bool,
) -> str | None:
    """Drop forced tool selection only for the isolated Simpletest provider.

    Claude thinking accepts only automatic or disabled tool selection. Both
    Anthropic ``{"type":"tool"|"any"}`` and OpenAI
    ``{"type":"function", ...}`` forms are recognized before the relay can
    normalize them. Omitting the field is equivalent to Anthropic ``auto``.
    """
    if provider is not ProviderEnum.SIMPLETEST_MESSAGES or not thinking_active:
        return None
    current = body.get(BODY_KEY_TOOL_CHOICE)
    if current is None:
        return None
    if isinstance(current, str):
        choice_type = current.strip().lower()
        forced = bool(choice_type) and choice_type not in _NON_FORCED_TOOL_CHOICE_TYPES
    elif isinstance(current, dict):
        choice_type = str(current.get("type") or "").strip().lower()
        forced = choice_type in {"any", "required", "tool", "function"}
    else:
        forced = False
    if not forced:
        return None
    body.pop(BODY_KEY_TOOL_CHOICE, None)
    return "thinking->tool_choice (dropped: simpletest Claude requires auto or none)"


def build_headers(
    context: RelayContext,
    credential: ProviderCredential,
    *,
    is_stream: bool = False,
    extra_headers: dict[str, str] | None = None,
    auth_style: str | None = None,
) -> dict[str, str]:
    """构建 Anthropic Messages API 请求头（含 auth）。

    根据 ``credential.anthropic_api_auth`` 在 ``x-api-key`` 与
    ``Authorization: Bearer ...`` 之间切换，这是 Anthropic 兼容厂商的唯一 auth 差异。
    ``is_stream=True`` 时 ``accept`` 切换为 SSE 以避免上游拒绝。

    ``extra_headers`` 是预留入口：``RelayContext`` / credential / model config 可
    通过此参数注入 ``anthropic-beta`` 等扩展 header，避免污染 ``LlmRequest``。
    ``context`` 保留参数位以便具体 provider 复制后注入追踪头。
    """
    _ = context
    # ``auth_style`` overrides ``credential.anthropic_api_auth`` when the runtime
    # catalog pins the auth scheme (e.g. MiMo -> bearer, see endpoint_profile.py).

    headers: dict[str, str] = {
        HEADER_CONTENT_TYPE: CONTENT_TYPE_JSON,
        HEADER_ACCEPT: ACCEPT_SSE if is_stream else ACCEPT_JSON,
        HEADER_ANTHROPIC_VERSION: DEFAULT_ANTHROPIC_VERSION,
    }

    if auth_style is None:
        auth_style = getattr(credential, "anthropic_api_auth", None)
    if auth_style == AUTH_STYLE_BEARER:
        headers[HEADER_AUTHORIZATION] = f"{AUTHORIZATION_BEARER_PREFIX}{credential.api_key}"
    else:
        headers[HEADER_X_API_KEY] = credential.api_key

    if extra_headers:
        # 调用方显式注入的 header 优先级最高；保留小写键风格。
        for key, value in extra_headers.items():
            if value is None:
                continue
            headers[key.lower()] = str(value)

    return headers


def _set_if_present(body: dict[str, Any], key: str, value: Any) -> None:
    """仅当字段非 ``None`` 时写入 payload。"""
    if value is not None:
        body[key] = value


# Re-export the adaptive type literal so external callers (audit
# pipelines, response parsers) can reach the same constant the builder
# uses; keeps the literal duplication off the public surface.
__all__ = [
    "THINKING_TYPE_ADAPTIVE",
    "build_headers",
    "build_request",
    "pop_request_audit",
]
