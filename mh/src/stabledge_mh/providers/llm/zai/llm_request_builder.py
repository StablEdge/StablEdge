"""LlmRequest → ZAI Chat Completions create payload。

本模块只负责 payload 外壳和兼容字段过滤：
  * 结构性转换委托 ``messages_to_completions_converter``
  * ZAI 专属字段（``thinking`` 对象 / ``tool_choice=auto`` 强制 / 不支持 tools
    剥离）委托 ``extra_fields``
  * 通用映射（``tool_choice`` 字面量）委托 ``field_mapping``

Builder 保持纯函数（除 extra_fields 的输入校验异常上抛）。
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
    REQ_KEY_DO_SAMPLE,
    REQ_KEY_MAX_TOKENS,
    REQ_KEY_MESSAGES,
    REQ_KEY_MODEL,
    REQ_KEY_REQUEST_ID,
    REQ_KEY_RESPONSE_FORMAT,
    REQ_KEY_STOP,
    REQ_KEY_STREAM,
    REQ_KEY_STREAM_OPTIONS,
    REQ_KEY_TEMPERATURE,
    REQ_KEY_THINKING,
    REQ_KEY_THINKING_EFFORT,
    REQ_KEY_TOOL_CHOICE,
    REQ_KEY_TOOLS,
    REQ_KEY_TOP_P,
    REQ_KEY_USER_ID,
    STREAM_OPTIONS_INCLUDE_USAGE_KEY,
    THINKING_KEY_TYPE,
    THINKING_TYPE_ENABLED,
)
from .field_mapping import map_tool_choice

# Anthropic 原生但 ZAI Chat Completions 不支持的字段；显式记录便于审计 / 调试。
ANTHROPIC_ONLY_FIELDS: frozenset[str] = frozenset(
    {
        "top_k",
        "container",
        "service_tier",
        "cache_control",
        "output_config",
        "inference_geo",
        # OpenAI 标准但 ZAI ``ChatCompletionTextRequest`` schema 未列出（首版剥离）
        "frequency_penalty",
        "presence_penalty",
        "logprobs",
        "top_logprobs",
        "seed",
        # ``reasoning_effort`` 不再剥离：自 GLM-5.2 起 ZAI 支持思考强度档位，
        # builder 通过 ``thinking_efforts`` 菜单解析出的 effort 注入顶层
        # ``thinking_effort``（见 ``_apply_zai_extensions``）。
        # ZAI ``tool_stream`` 是流式 Function Calls 专属字段，首版不支持
        "tool_stream",
    }
)


def build_request(request: LlmRequest, context: RelayContext) -> dict[str, Any]:
    """将 ``LlmRequest`` 构建为 ZAI Chat Completions JSON 请求体。

    ``max_tokens`` 语义：
      * ``None`` -> 不写该字段，由上游用自己的默认值（P-036b）
      * ``0``    -> 保留（合法的"仅预热"请求）
      * 正整数   -> 透传为 ``max_tokens``

    智谱《对话补全》API 文档 ``ChatCompletionTextRequest.max_tokens`` 使用
    OpenAI 旧字段名 ``max_tokens``（不接受新版 ``max_completion_tokens``），
    与 deepseek / qwen / moonshot 同形。

    被静默忽略的字段 + multimodal 拒绝审计 + tool_choice 降级审计都会写入
    内部键 ``_ignored_fields``（不发往上游，由 ``strip_internal_fields`` 在
    序列化前剥离；测试可断言其内容）。
    """
    audit: list[str] = []
    chat_messages = request_converter.messages_to_chat_messages(request.messages, audit=audit)
    system_messages = request_converter.system_to_messages(request.system)
    body: dict[str, Any] = {
        REQ_KEY_MODEL: context.provider_model,
        REQ_KEY_MESSAGES: system_messages + chat_messages,
    }
    put_optional_max_tokens(body, REQ_KEY_MAX_TOKENS, request.max_tokens)

    tools_payload = request_converter.tools_to_chat_tools(
        request.tools, audit=audit, tool_schema_policy=context.tool_schema_policy
    )
    if tools_payload is not None:
        body[REQ_KEY_TOOLS] = tools_payload

    tool_choice_payload, tool_choice_audit = map_tool_choice(request.tool_choice)
    if tool_choice_payload is not None:
        body[REQ_KEY_TOOL_CHOICE] = tool_choice_payload

    _set_if_present(body, REQ_KEY_TEMPERATURE, request.temperature)
    _set_if_present(body, REQ_KEY_TOP_P, request.top_p)
    _set_if_present(body, REQ_KEY_RESPONSE_FORMAT, request.response_format)

    if request.stop_sequences is not None:
        # 智谱《对话补全》API 文档 "stop" 行：当前仅支持单个 stop 词，
        # array 形态保留以与 OpenAI 兼容；上游会按需取首元素。
        body[REQ_KEY_STOP] = list(request.stop_sequences)

    if request.stream:
        body[REQ_KEY_STREAM] = True
        # ZAI 默认在最后一个 chunk 中附带 usage，与 OpenAI Chat Completions
        # 流式格式一致；为兼容部分代理仍显式上送 ``stream_options.include_usage``。
        body[REQ_KEY_STREAM_OPTIONS] = {STREAM_OPTIONS_INCLUDE_USAGE_KEY: True}

    audit.extend(_apply_zai_extensions(body, request, context))
    if tool_choice_audit is not None:
        audit.append(tool_choice_audit)
    audit.extend(_collect_ignored_fields(request))
    if audit:
        body["_ignored_fields"] = sorted(set(audit))

    _ = (REQ_KEY_DO_SAMPLE, REQ_KEY_REQUEST_ID, REQ_KEY_USER_ID)  # 预留扩展位
    return body


def build_headers(
    context: RelayContext,
    credential: ProviderCredential,
    *,
    is_stream: bool = False,
    extra_headers: dict[str, str] | None = None,
) -> dict[str, str]:
    """构建 ZAI Chat Completions 请求头（始终使用 Bearer 认证）。

    智谱《对话补全》API 文档 ``securitySchemes.bearerAuth`` 行：
    "使用以下格式进行身份验证：Bearer <your api key>"。
    """
    _ = context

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
def _set_if_present(body: dict[str, Any], key: str, value: Any) -> None:
    """仅当字段非 ``None`` 时写入 payload。"""
    if value is not None:
        body[key] = value


def _apply_zai_extensions(
    body: dict[str, Any],
    request: LlmRequest,
    context: RelayContext,
) -> list[str]:
    """把 ZAI 专属字段写入 body，并收集审计标签。

    顺序：
      1. 模型层 thinking 三态 gating（``thinking_gating.gate_thinking``）
      2. 通过 gate 的 thinking → ZAI ``thinking`` 对象（含 ``clear_thinking``）
      3. 剥离首版不支持的 tool type（retrieval / web_search / mcp）
      4. ZAI 仅支持 ``tool_choice=auto``，强制降级其他取值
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
        provider_label="zai",
    )
    audit.extend(decision.audit)
    if decision.thinking_payload is not None:
        thinking_obj, thinking_audit = extra_fields.normalize_thinking(
            decision.thinking_payload, preserve_thinking=True
        )
        audit.extend(thinking_audit)
        if thinking_obj is not None:
            body[REQ_KEY_THINKING] = thinking_obj
            # GLM-5.2 思考强度档位（High / Max）。仅在 thinking 实际 enabled
            # 时注入；effort 值来自 ``thinking_efforts`` 菜单解析
            # （``apply_thinking_effort`` → ``applied.reasoning_effort``），
            # disabled / vendor_default 路径不会到这里或 reasoning_effort 为空。
            if (
                thinking_obj.get(THINKING_KEY_TYPE) == THINKING_TYPE_ENABLED
                and applied.reasoning_effort
            ):
                body[REQ_KEY_THINKING_EFFORT] = applied.reasoning_effort
                audit.append(f"thinking_effort={applied.reasoning_effort}")

    audit.extend(extra_fields.filter_unsupported_tools(body))
    audit.extend(extra_fields.resolve_zai_tool_choice(body))

    return audit


def _collect_ignored_fields(request: LlmRequest) -> list[str]:
    """收集 Builder 静默忽略的请求字段名（Anthropic 专属字段 + ZAI 不支持字段）。"""
    ignored: list[str] = []
    for field_name in ANTHROPIC_ONLY_FIELDS:
        value = getattr(request, field_name, None)
        if value is not None:
            ignored.append(field_name)
    return sorted(ignored)
