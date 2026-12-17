"""DeepSeek 专属请求字段透传与审计。

从 ``llm_request_builder.py`` 拆出，承载 DeepSeek 专属字段过滤、校验与审计：
  * ``thinking``：仅允许 ``{"type": "enabled" | "disabled"}`` 形态；
    剥离 Anthropic ``budget_tokens`` 字段（DeepSeek 无此字段——budget 用
    ``reasoning_effort`` 控制）；非法形态丢弃 + 审计。
  * ``reasoning_effort``：``low/medium -> high``，``xhigh -> max``，``high/max`` 透传。
  * ``response_format``：仅允许 ``text|json_object``（``docs/Completions/5.JSON
    Output.md``）。``json_schema`` 形态 DeepSeek 首版不支持。
  * ``user_id``：来源 ``LlmRequest.metadata["user_id"]``（兜底
    ``metadata["user"]``），透传时校验非空字符串。
  * ``tools count``：超过 ``MAX_TOOLS_COUNT (128)`` 抛 ``NonRetryableProviderException``。

builder 保持瘦身（编排），所有 DeepSeek 专属字段逻辑集中在本文件。

> 思考模式下的"忽略字段"审计（``docs/Completions/1.Thinking Mode.md`` "When
> thinking mode is enabled, the following parameters are ignored:
> temperature, top_p, presence_penalty, frequency_penalty"）：本仓库首版
> **不剥离**这些字段，仍然按用户意图上送；上游会忽略但不会 400。审计标签
> ``thinking-mode-ignored-by-upstream:<field>`` 写入 ``_ignored_fields``，
> 方便测试 / 排障识别这种"上送了但上游忽略"的情况。
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException

from .constants import (
    MAX_TOOLS_COUNT,
    RESPONSE_FORMAT_KEY_TYPE,
    RESPONSE_FORMAT_TYPE_JSON_OBJECT,
    RESPONSE_FORMAT_TYPE_TEXT,
    THINKING_KEY_TYPE,
    THINKING_TYPE_DISABLED,
    THINKING_TYPE_ENABLED,
)
from .field_mapping import (
    effort_from_thinking_budget,
    normalize_reasoning_effort,
)

# matrix v2 §2.1: ``adaptive`` is the unified-interface third state and
# DeepSeek does not expose a separate adaptive wire field — the builder
# normalises adaptive to ``thinking={"type":"enabled"}`` before reaching
# the vendor. The literal is duplicated here (rather than imported from
# the gating module) to keep the deepseek package free of cross-package
# imports for a single string constant.
_THINKING_TYPE_ADAPTIVE = "adaptive"
_VALID_THINKING_TYPES: frozenset[str] = frozenset(
    {THINKING_TYPE_ENABLED, THINKING_TYPE_DISABLED, _THINKING_TYPE_ADAPTIVE}
)
_VALID_RESPONSE_FORMAT_TYPES: frozenset[str] = frozenset(
    {RESPONSE_FORMAT_TYPE_TEXT, RESPONSE_FORMAT_TYPE_JSON_OBJECT}
)

# 思考模式下上游忽略的字段（见模块 docstring）。
THINKING_MODE_UPSTREAM_IGNORED_FIELDS: frozenset[str] = frozenset(
    {"temperature", "top_p", "presence_penalty", "frequency_penalty"}
)

# user_id metadata 来源键（``LlmRequest.metadata``）。
_USER_ID_METADATA_KEYS: tuple[str, ...] = ("user_id", "user")


def normalize_thinking(
    value: Any,
) -> tuple[dict[str, Any] | None, str | None, list[str]]:
    """``LlmRequest.thinking`` → DeepSeek 顶层 ``thinking`` 字段 + 派生 effort。

    返回 ``(thinking_payload, derived_effort, audit_tags)``：
      * ``thinking_payload`` —— 上送 body 的 ``thinking`` 子结构；``None`` 表示
        不上送（DeepSeek 不显式给 ``thinking`` 时默认按 enabled 处理）。
      * ``derived_effort`` —— 当 Anthropic ``thinking.budget_tokens`` 存在时
        由 budget 推导出的 effort（仅作为 builder 端候选，最终是否生效仍由
        ``request.reasoning_effort`` 优先级决定）。
      * ``audit_tags`` —— 非法 / 被剥离字段审计。

    DeepSeek ``thinking`` 形态只接受 ``{"type": "enabled" | "disabled"}``，
    与 Moonshot 不同：DeepSeek 没有 ``keep`` 子字段，也没有 ``budget_tokens``
    顶层入口（``docs/Completions/1.Thinking Mode.md``）。
    """
    audit: list[str] = []
    if value is None:
        return None, None, audit
    if not isinstance(value, dict):
        audit.append(f"thinking (unknown_form: {type(value).__name__})")
        return None, None, audit

    raw_type = value.get(THINKING_KEY_TYPE)
    if not isinstance(raw_type, str) or raw_type.lower() not in _VALID_THINKING_TYPES:
        audit.append(f"thinking (invalid_type: {raw_type!r})")
        return None, _derive_effort_from_budget(value, audit), audit

    canonical_type = raw_type.lower()
    if canonical_type == _THINKING_TYPE_ADAPTIVE:
        # DeepSeek lacks an adaptive wire field; matrix v2 §2.1
        # normalises adaptive to enabled before reaching the vendor.
        # The audit tag tracks the rewrite so observability surfaces
        # the translation.
        audit.append("thinking (adaptive→enabled: deepseek has no adaptive wire field)")
        canonical_type = THINKING_TYPE_ENABLED

    payload: dict[str, Any] = {THINKING_KEY_TYPE: canonical_type}

    if "keep" in value:
        audit.append("thinking.keep (stripped: deepseek has no keep field)")

    derived_effort = _derive_effort_from_budget(value, audit)

    for unknown_key in value.keys() - {THINKING_KEY_TYPE, "keep", "budget_tokens"}:
        audit.append(f"thinking.{unknown_key} (stripped: unknown field)")

    return payload, derived_effort, audit


def normalize_response_format(
    value: Any,
) -> tuple[dict[str, Any] | None, list[str]]:
    """``LlmRequest.response_format`` → DeepSeek ``response_format`` 字段。

    DeepSeek 仅支持 ``text`` / ``json_object`` 两种形态（``docs/Completions/5.JSON
    Output.md``）；``json_schema`` / ``json_object`` w/ schema 不在本版本支持，
    遇到时丢弃 + 审计。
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

    return {RESPONSE_FORMAT_KEY_TYPE: raw_type}, audit


def normalize_user_id(metadata: Any) -> tuple[str | None, list[str]]:
    """从 ``LlmRequest.metadata`` 中抽取 ``user_id``，校验非空字符串。

    DeepSeek ``user_id`` 用于 KV Cache / 调度隔离（``docs/Completions/7.KV
    Cache.md``）。非 dict / 非 str / 空字符串 → ``None`` + 审计。
    """
    audit: list[str] = []
    if metadata is None:
        return None, audit
    if not isinstance(metadata, dict):
        audit.append(f"user_id (metadata.unknown_form: {type(metadata).__name__})")
        return None, audit
    for key in _USER_ID_METADATA_KEYS:
        candidate = metadata.get(key)
        if candidate is None:
            continue
        if isinstance(candidate, str) and candidate:
            return candidate, audit
        audit.append(f"user_id (metadata.{key} invalid: must be non-empty string)")
        return None, audit
    return None, audit


def resolve_reasoning_effort(
    request_effort: Any,
    derived_from_thinking: str | None,
) -> tuple[str | None, list[str]]:
    """决定最终上送的 ``reasoning_effort``。

    优先级：
      1. ``request.reasoning_effort`` 显式值（经 ``normalize_reasoning_effort``
         归一化为 ``high|max``）
      2. ``thinking.budget_tokens`` 推导的 effort
      3. ``None`` —— 不上送，让上游用默认值

    返回 ``(effort_value, audit_tags)``。
    """
    audit: list[str] = []
    if request_effort is not None:
        normalized, tag = normalize_reasoning_effort(request_effort)
        if tag is not None:
            audit.append(tag)
        if normalized is not None:
            return normalized, audit
    if derived_from_thinking is not None:
        return derived_from_thinking, audit
    return None, audit


def is_thinking_mode_enabled(thinking_payload: dict[str, Any] | None) -> bool:
    """按最终上送 body 的 ``thinking`` 值判断 DeepSeek 是否处于思考模式。

    * ``None``（body 不带 ``thinking``）→ ``True``：DeepSeek 开关默认 ``enabled``
      （``docs/Completions/1.Thinking Mode.md`` 注 (1)）。
    * ``{"type": "enabled"}`` → ``True``；``{"type": "disabled"}`` → ``False``。
    * 其他形态（builder 不会产出）保守视为 ``True``，与上游默认一致。
    """
    if not isinstance(thinking_payload, dict):
        return True
    return str(thinking_payload.get(THINKING_KEY_TYPE) or "").lower() != THINKING_TYPE_DISABLED


def collect_thinking_mode_ignored_fields(
    thinking_payload: dict[str, Any] | None,
    *,
    request_temperature: Any,
    request_top_p: Any,
    request_presence_penalty: Any,
    request_frequency_penalty: Any,
) -> list[str]:
    """当 ``thinking.type=enabled`` 且用户显式提供以下字段时，记录审计标签。

    DeepSeek 文档明确：思考模式下 ``temperature/top_p/presence_penalty/
    frequency_penalty`` 被上游忽略；本函数不剥离这些字段（保持调用方意图，
    与 OpenAI / Moonshot 对齐），而是给审计标签 ``thinking-mode-ignored-by-
    upstream:<field>`` 方便测试与排障。
    """
    audit: list[str] = []
    if not isinstance(thinking_payload, dict):
        return audit
    if str(thinking_payload.get(THINKING_KEY_TYPE) or "").lower() != THINKING_TYPE_ENABLED:
        return audit
    field_values = {
        "temperature": request_temperature,
        "top_p": request_top_p,
        "presence_penalty": request_presence_penalty,
        "frequency_penalty": request_frequency_penalty,
    }
    for field_name, value in field_values.items():
        if value is not None and field_name in THINKING_MODE_UPSTREAM_IGNORED_FIELDS:
            audit.append(f"thinking-mode-ignored-by-upstream:{field_name}")
    return audit


def enforce_tools_limit(tools_payload: list[dict[str, Any]] | None) -> None:
    """DeepSeek ``tools`` 最多 ``MAX_TOOLS_COUNT`` 个（``docs/Completions/6.Tool
    Calls.md`` "Note" 章节）。超出立刻抛 ``NonRetryableProviderException``。
    """
    if not tools_payload:
        return
    count = len(tools_payload)
    if count > MAX_TOOLS_COUNT:
        raise NonRetryableProviderException(
            message=(
                "deepseek tools count exceeds limit: "
                f"got={count}, max={MAX_TOOLS_COUNT} "
                "(see docs/Completions/6.Tool Calls.md)"
            ),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=400,
        )


# ---------------------------------------------------------------------------
# 内部 helpers
# ---------------------------------------------------------------------------
def _derive_effort_from_budget(
    value: dict[str, Any],
    audit: list[str],
) -> str | None:
    """从 ``thinking.budget_tokens`` 推导 DeepSeek ``reasoning_effort``。

    DeepSeek 没有 ``budget_tokens`` 顶层字段；当上游请求带 Anthropic ``thinking
    .budget_tokens`` 时，本仓库映射到 ``reasoning_effort`` 表达接近的"思考深度"。
    本函数同时把 ``budget_tokens`` 列入审计标签（说明该字段被剥离 + 派生为 effort）。
    """
    budget = value.get("budget_tokens")
    if not isinstance(budget, int) or budget <= 0:
        if budget is not None:
            audit.append(
                "thinking.budget_tokens "
                f"(stripped: deepseek has no budget_tokens; invalid value={budget!r})"
            )
        return None
    audit.append(
        "thinking.budget_tokens "
        f"(stripped: deepseek has no budget_tokens; derived reasoning_effort from budget={budget})"
    )
    return effort_from_thinking_budget(budget)
