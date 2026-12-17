"""LlmRequest → Qwen Chat Completions create payload。

本模块只负责 payload 外壳和兼容字段过滤：
  * 结构性转换委托 ``messages_to_completions_converter``
  * Qwen 专属字段（``enable_thinking`` / ``thinking_budget`` /
    思考模式 tool_choice 互斥）委托 ``extra_fields``
  * 通用映射（``tool_choice`` 字面量）委托 ``field_mapping``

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
    REQ_KEY_ENABLE_THINKING,
    REQ_KEY_FREQUENCY_PENALTY,
    REQ_KEY_LOGPROBS,
    REQ_KEY_MAX_TOKENS,
    REQ_KEY_MESSAGES,
    REQ_KEY_MODEL,
    REQ_KEY_PARALLEL_TOOL_CALLS,
    REQ_KEY_PRESENCE_PENALTY,
    REQ_KEY_PRESERVE_THINKING,
    REQ_KEY_REASONING_EFFORT,
    REQ_KEY_RESPONSE_FORMAT,
    REQ_KEY_SEED,
    REQ_KEY_STOP,
    REQ_KEY_STREAM,
    REQ_KEY_STREAM_OPTIONS,
    REQ_KEY_TEMPERATURE,
    REQ_KEY_THINKING_BUDGET,
    REQ_KEY_TOOL_CHOICE,
    REQ_KEY_TOOLS,
    REQ_KEY_TOP_LOGPROBS,
    REQ_KEY_TOP_P,
    STREAM_OPTIONS_INCLUDE_USAGE_KEY,
)
from .field_mapping import map_tool_choice

# Anthropic 原生但 Qwen Chat Completions 不支持的字段；显式记录便于审计 / 调试。
ANTHROPIC_ONLY_FIELDS: frozenset[str] = frozenset(
    {
        "top_k",  # Qwen 支持 top_k 但需走 extra_body / 非 OpenAI 标准位，首版剥离
        "container",
        "service_tier",
        "cache_control",
        "output_config",
        "inference_geo",
    }
)


def build_request(request: LlmRequest, context: RelayContext) -> dict[str, Any]:
    """将 ``LlmRequest`` 构建为 Qwen Chat Completions JSON 请求体。

    ``max_tokens`` 语义：
      * ``None`` -> 不写该字段，由上游用自己的默认值（P-036b）
      * ``0``    -> 保留（合法的"仅预热"请求）
      * 正整数   -> 透传为 ``max_tokens``

    百炼《OpenAI 兼容 - Chat》文档 curl 示例使用 OpenAI 旧字段
    ``max_tokens``（不接受新版 ``max_completion_tokens``），与 deepseek /
    moonshot 同形，与 ``general_completions`` 不同。

    被静默忽略的字段会写入内部键 ``_ignored_fields``（不发往上游，由
    ``strip_internal_fields`` 在序列化前剥离；测试可断言其内容）。
    """
    chat_messages = _build_messages(request)
    body: dict[str, Any] = {
        REQ_KEY_MODEL: context.provider_model,
        REQ_KEY_MESSAGES: chat_messages,
    }
    put_optional_max_tokens(body, REQ_KEY_MAX_TOKENS, request.max_tokens)

    tools_payload = request_converter.tools_to_chat_tools(
        request.tools, tool_schema_policy=context.tool_schema_policy
    )
    if tools_payload is not None:
        body[REQ_KEY_TOOLS] = tools_payload

    tool_choice_payload, tool_choice_audit = map_tool_choice(request.tool_choice)
    if tool_choice_payload is not None:
        body[REQ_KEY_TOOL_CHOICE] = tool_choice_payload

    _set_if_present(body, REQ_KEY_TEMPERATURE, request.temperature)
    _set_if_present(body, REQ_KEY_TOP_P, request.top_p)
    _set_if_present(body, REQ_KEY_RESPONSE_FORMAT, request.response_format)
    _set_if_present(body, REQ_KEY_SEED, request.seed)
    _set_if_present(body, REQ_KEY_FREQUENCY_PENALTY, request.frequency_penalty)
    _set_if_present(body, REQ_KEY_PRESENCE_PENALTY, request.presence_penalty)
    _set_if_present(body, REQ_KEY_LOGPROBS, request.logprobs)
    _set_if_present(body, REQ_KEY_TOP_LOGPROBS, request.top_logprobs)
    # ``reasoning_effort`` 字段的写入移到 ``_apply_qwen_extensions``，因为该
    # 函数会先通过 :func:`apply_thinking_effort` 解析 ``thinking_efforts`` 选项，
    # 把命中的 ``wire`` 翻译为 ``thinking_budget`` 或 ``reasoning_effort``。若
    # 放在这里直接读取 ``request.reasoning_effort``，当选中的 wire 是 ``int``
    # 型 ``thinking_budget`` 时，两个互斥参数会同时出现在 wire body 中。

    if request.stop_sequences is not None:
        body[REQ_KEY_STOP] = list(request.stop_sequences)

    if request.stream:
        body[REQ_KEY_STREAM] = True
        # 百炼《OpenAI 兼容 - Chat》文档流式输出示例显式使用
        # ``stream_options.include_usage=true`` 让 usage 出现在尾 chunk 中，
        # 与 ``general_completions`` / DeepSeek / Moonshot 一致。
        body[REQ_KEY_STREAM_OPTIONS] = {STREAM_OPTIONS_INCLUDE_USAGE_KEY: True}

    audit: list[str] = []
    audit.extend(_apply_qwen_extensions(body, request, context))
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
    """构建 Qwen Chat Completions 请求头（始终使用 Bearer 认证）。

    ``context`` 预留参数位，方便注入 ``trace_id`` 等追踪头。
    ``extra_headers`` 允许 RelayContext / credential / model 配置注入扩展 header
    （例如 ``X-DashScope-DataInspection``，详见百炼《OpenAI 兼容 - Chat》文档
    同名 header 行）。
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


def _apply_qwen_extensions(
    body: dict[str, Any],
    request: LlmRequest,
    context: RelayContext,
) -> list[str]:
    """把 Qwen 专属顶层字段写入 body，并收集审计标签。

    顺序：
      1. 模型层 thinking 三态 gating（``thinking_gating.gate_thinking``）
      2. 通过 gate 的 thinking → ``enable_thinking`` + ``thinking_budget``
      3. 思考模式 + 强制工具调用互斥时把 ``tool_choice`` 降级 ``auto``
    """
    audit: list[str] = []

    capability = ThinkingCapability.from_relay_context(context)
    applied = apply_thinking_effort(
        request.thinking,
        request.reasoning_effort,
        context.thinking_efforts,
        context.provider,
        provider_label="qwen",
    )
    audit.extend(applied.audit)
    decision = gate_thinking(
        applied.thinking,
        capability,
        provider_label="qwen",
    )
    audit.extend(decision.audit)
    enable_thinking: bool | None = None
    thinking_budget: int | None = None
    # A menu option whose wire names an effort field says the model takes
    # ``reasoning_effort`` itself (model data, e.g. the capability table):
    # send it as is, never turn it into a budget (the two are exclusive
    # upstream). A bare request effort without such an option keeps the
    # effort -> budget table.
    effort_is_wire = (
        applied.option is not None
        and applied.option.wire is not None
        and applied.reasoning_effort is not None
    )
    if decision.thinking_payload is not None:
        enable_thinking, normalized_budget, thinking_audit = extra_fields.normalize_thinking(
            decision.thinking_payload,
            effort_hint=None if effort_is_wire else applied.reasoning_effort,
        )
        audit.extend(thinking_audit)
        # ``thinking_efforts`` 选中项的 ``int`` wire（``thinking_budget``）
        # 优先于 ``effort_hint`` 的查表结果——前者是运营显式配置的 budget，
        # 不允许被 effort→budget 默认表覆盖。仅当 gate 决议为「思考开启」
        # （enabled / adaptive）时才注入 budget；disabled 路径必须把
        # ``thinking_efforts`` 隐藏起来，避免上送互斥参数。
        if enable_thinking:
            if applied.thinking_budget is not None:
                thinking_budget = applied.thinking_budget
            else:
                thinking_budget = normalized_budget
    if enable_thinking is not None:
        body[REQ_KEY_ENABLE_THINKING] = enable_thinking
        if enable_thinking:
            body[REQ_KEY_PRESERVE_THINKING] = True
    if thinking_budget is not None:
        body[REQ_KEY_THINKING_BUDGET] = thinking_budget

    # ``reasoning_effort``：哪些模型支持由模型数据（档位 wire）决定。
    # 仅在没有显式 ``thinking_budget`` 时才写入，避免和 ``thinking_budget`` 互斥参数
    # 同时出现。优先级源自 ``thinking_efforts`` 选中项的 wire（如果适用），
    # 否则使用请求自带的 reasoning_effort。
    if thinking_budget is None and applied.reasoning_effort:
        body[REQ_KEY_REASONING_EFFORT] = str(applied.reasoning_effort)

    # Not sent -> the upstream uses the model's default; the model data says
    # whether that default thinks (Me's thinking-on-by-default models).
    on_by_default = capability.supports_thinking and (
        capability.thinking_forced or capability.default_thinking
    )
    audit.extend(
        extra_fields.resolve_tool_choice_for_thinking(
            body,
            enable_thinking=enable_thinking,
            on_by_default=on_by_default,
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
