"""Moonshot 专属请求字段透传与审计。

从 ``llm_request_builder.py`` 拆出，专门承载 Kimi 专属字段的过滤、校验与审计：
  * ``thinking``：仅允许 ``{"type": "enabled" | "disabled", "keep"?: "all"}`` 形态；
    剥离 Anthropic ``budget_tokens`` 字段（Moonshot 无此字段）；非法形态丢弃 + 审计
  * ``partial``：only-last-assistant 校验由 converter 完成；这里仅校验
    ``response_format=json_object + partial`` 互斥（``docs/5.Partial Mode.md`` Warning）
  * ``response_format``：``text|json_object|json_schema`` 三种合法形态透传
  * ``prompt_cache_key`` / ``safety_identifier``：仅当输入有效字符串时透传
  * ``tools.strict``：Moonshot 工具 schema 默认严格，仅显式给出时透传
  * ``tools count``：超过 ``MAX_TOOLS_COUNT`` 抛 ``NonRetryableProviderException``

builder 保持瘦身（编排），所有 Kimi 专属字段逻辑集中在本文件。
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException

from .constants import (
    MAX_TOOLS_COUNT,
    MSG_KEY_PARTIAL,
    MSG_KEY_ROLE,
    RESPONSE_FORMAT_KEY_JSON_SCHEMA,
    RESPONSE_FORMAT_KEY_TYPE,
    RESPONSE_FORMAT_TYPE_JSON_OBJECT,
    RESPONSE_FORMAT_TYPE_JSON_SCHEMA,
    RESPONSE_FORMAT_TYPE_TEXT,
    ROLE_ASSISTANT,
    THINKING_KEY_KEEP,
    THINKING_KEY_TYPE,
    THINKING_TYPE_DISABLED,
    THINKING_TYPE_ENABLED,
)

# matrix v2 §2.1: ``adaptive`` is the unified-interface third state.
# Moonshot does not expose an adaptive wire field — the builder rewrites
# adaptive to ``thinking={"type":"enabled"}`` before reaching the
# vendor. The literal duplication is intentional (see equivalent comment
# in deepseek/extra_fields.py).
_THINKING_TYPE_ADAPTIVE = "adaptive"
_VALID_THINKING_TYPES: frozenset[str] = frozenset(
    {THINKING_TYPE_ENABLED, THINKING_TYPE_DISABLED, _THINKING_TYPE_ADAPTIVE}
)
_VALID_THINKING_KEEP: frozenset[str] = frozenset({"all"})
_VALID_RESPONSE_FORMAT_TYPES: frozenset[str] = frozenset(
    {
        RESPONSE_FORMAT_TYPE_TEXT,
        RESPONSE_FORMAT_TYPE_JSON_OBJECT,
        RESPONSE_FORMAT_TYPE_JSON_SCHEMA,
    }
)


def normalize_thinking(value: Any) -> tuple[dict[str, Any] | None, list[str]]:
    """``LlmRequest.thinking`` → Moonshot 顶层 ``thinking`` 字段。

    返回 ``(thinking_payload, audit_tags)``：
      * ``None`` / 非 dict / 缺合法 ``type`` → ``(None, ["thinking (...)"])``（如有原因）
      * 合法 ``{"type":"enabled"|"disabled"}``：保留；若额外有 ``keep="all"``
        且 ``type="enabled"`` 则透传，否则丢弃 keep 字段
      * Anthropic ``budget_tokens`` 字段：剥离 + 审计标签
        ``thinking.budget_tokens (stripped: moonshot has no budget_tokens)``
      * 其他未知字段：剥离 + 审计标签

    Moonshot ``thinking`` 不包含 ``budget_tokens``（参考 Moonshot《模型概览》文档 /
    ``docs/6.Chat`` 的 KimiK26ChatRequest.thinking schema）。
    """
    audit: list[str] = []
    if value is None:
        return None, audit
    if not isinstance(value, dict):
        audit.append(f"thinking (unknown_form: {type(value).__name__})")
        return None, audit

    raw_type = value.get(THINKING_KEY_TYPE)
    if not isinstance(raw_type, str) or raw_type.lower() not in _VALID_THINKING_TYPES:
        audit.append(f"thinking (invalid_type: {raw_type!r})")
        return None, audit

    canonical_type = raw_type.lower()
    if canonical_type == _THINKING_TYPE_ADAPTIVE:
        audit.append("thinking (adaptive→enabled: moonshot has no adaptive wire field)")
        canonical_type = THINKING_TYPE_ENABLED

    payload: dict[str, Any] = {THINKING_KEY_TYPE: canonical_type}
    keep = value.get(THINKING_KEY_KEEP)
    if isinstance(keep, str) and keep.lower() in _VALID_THINKING_KEEP:
        if canonical_type == THINKING_TYPE_ENABLED:
            payload[THINKING_KEY_KEEP] = keep.lower()
        else:
            audit.append("thinking.keep (stripped: only meaningful when type=enabled)")
    elif keep is not None:
        audit.append(f"thinking.keep (invalid_value: {keep!r})")

    if "budget_tokens" in value:
        audit.append("thinking.budget_tokens (stripped: moonshot has no budget_tokens)")

    for unknown_key in value.keys() - {THINKING_KEY_TYPE, THINKING_KEY_KEEP, "budget_tokens"}:
        audit.append(f"thinking.{unknown_key} (stripped: unknown field)")

    return payload, audit


def normalize_response_format(
    value: Any,
    *,
    chat_messages: list[dict[str, Any]],
) -> tuple[dict[str, Any] | None, list[str]]:
    """``LlmRequest.response_format`` → Moonshot ``response_format`` 字段。

    返回 ``(response_format_payload, audit_tags)``。

    校验：
      * 非 dict / 缺合法 ``type`` → 丢弃 + 审计
      * ``type=json_object`` 且最后一条 assistant 含 ``partial=true``：拒绝（抛
        ``NonRetryableProviderException``），与 ``docs/5.Partial Mode.md`` Warning
        对齐
      * ``type=json_schema``：必须含 ``json_schema`` 子字段；否则丢弃 + 审计
      * ``type=text``：直接透传
    """
    audit: list[str] = []
    if value is None:
        return None, audit
    if not isinstance(value, dict):
        audit.append(f"response_format (unknown_form: {type(value).__name__})")
        return None, audit

    raw_type = value.get(RESPONSE_FORMAT_KEY_TYPE)
    if not isinstance(raw_type, str) or raw_type not in _VALID_RESPONSE_FORMAT_TYPES:
        audit.append(f"response_format (invalid_type: {raw_type!r})")
        return None, audit

    if raw_type == RESPONSE_FORMAT_TYPE_JSON_OBJECT and _last_assistant_is_partial(chat_messages):
        raise NonRetryableProviderException(
            message=(
                "moonshot rejects response_format=json_object combined with "
                "Partial Mode on the last assistant message; see docs/5.Partial "
                "Mode.md note"
            ),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=400,
        )

    if raw_type == RESPONSE_FORMAT_TYPE_JSON_SCHEMA:
        schema_payload = value.get(RESPONSE_FORMAT_KEY_JSON_SCHEMA)
        if not isinstance(schema_payload, dict) or not schema_payload:
            audit.append("response_format (json_schema missing payload)")
            return None, audit
        return {
            RESPONSE_FORMAT_KEY_TYPE: raw_type,
            RESPONSE_FORMAT_KEY_JSON_SCHEMA: dict(schema_payload),
        }, audit

    return {RESPONSE_FORMAT_KEY_TYPE: raw_type}, audit


def normalize_string_field(value: Any, field_name: str) -> tuple[str | None, list[str]]:
    """``prompt_cache_key`` / ``safety_identifier`` 通用归一化。

    Moonshot 文档（``docs/6.Chat`` ChatRequestBase）要求字符串；
    非 str / 空字符串视为无效，返回 ``None`` + 审计。
    """
    audit: list[str] = []
    if value is None:
        return None, audit
    if not isinstance(value, str) or not value:
        audit.append(f"{field_name} (invalid: must be non-empty string)")
        return None, audit
    return value, audit


def enforce_tools_limit(tools_payload: list[dict[str, Any]] | None) -> None:
    """Moonshot ``tools`` 最多 128 个（Moonshot《Tool Use》文档）。

    超出立刻抛 ``NonRetryableProviderException``；空 / ``None`` 不校验。
    """
    if not tools_payload:
        return
    count = len(tools_payload)
    if count > MAX_TOOLS_COUNT:
        raise NonRetryableProviderException(
            message=(
                "moonshot tools count exceeds limit: "
                f"got={count}, max={MAX_TOOLS_COUNT} (see the Moonshot Tool Use docs)"
            ),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=400,
        )


def _last_assistant_is_partial(chat_messages: list[dict[str, Any]]) -> bool:
    """判定最后一条 assistant message 是否含 ``partial=true``。"""
    for message in reversed(chat_messages):
        if not isinstance(message, dict):
            continue
        if str(message.get(MSG_KEY_ROLE) or "") == ROLE_ASSISTANT:
            return bool(message.get(MSG_KEY_PARTIAL))
    return False
