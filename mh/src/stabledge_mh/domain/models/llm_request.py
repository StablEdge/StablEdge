"""统一 LLM 请求 Domain Model — 以 Anthropic Messages API 为基础扩展。

所有字段命名以 Anthropic Messages API 为准，非重复性 OpenAI 扩展字段
以独立命名保留。Builder 根据 provider 能力决定哪些字段向上游传递。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(slots=True)
class LlmRequest:
    # ── 内部追踪（不传递上游） ──
    trace_id: str
    request_id: str

    # ── 必填（Anthropic Messages API） ──
    model: str
    messages: list[dict[str, Any]]
    # ``None``: neither the caller nor the model set it. Builders apply the
    # protocol rule in :mod:`app.providers.llm.max_tokens_policy` (P-036b).
    max_tokens: int | None

    # ── Anthropic 原生可选字段 ──
    system: str | list[dict[str, Any]] | None = None
    tools: list[dict[str, Any]] | None = None
    tool_choice: str | dict[str, Any] | None = None
    # ``thinking`` is a four-state caller-controlled switch. ``model-hub``
    # treats each state as a distinct semantic and never injects a value
    # the caller did not pass:
    #   * ``None``                              — caller did not opt in;
    #     no thinking field is propagated upstream and the vendor's own
    #     default (governed by ``model_config.default_thinking``) wins.
    #   * ``{"type": "enabled"}``               — caller explicitly turns
    #     thinking on. Per-provider builders translate to the vendor
    #     wire field; ``LlmRequest.reasoning_effort`` selects an entry
    #     from ``model_config.thinking_efforts`` whose ``wire`` then
    #     drives the budget / effort value.
    #   * ``{"type": "adaptive"}``              — caller asks the vendor
    #     to choose effort itself when supported (anthropic adaptive
    #     mode). For providers that do not expose adaptive (qwen,
    #     deepseek, moonshot, zai), the builder falls back to the
    #     ``enabled`` translation; for ``supports_thinking=false`` the
    #     gating layer downgrades to ``None``.
    #   * ``{"type": "disabled"}``              — caller hard-disables
    #     thinking. The gating layer rejects the request when the
    #     model's ``supports_thinking_disabled=false`` or
    #     ``thinking_forced=true``.
    thinking: dict[str, Any] | None = None
    temperature: float | None = None
    top_p: float | None = None
    top_k: int | None = None
    stop_sequences: list[str] | None = None
    metadata: dict[str, Any] | None = None
    service_tier: str | None = None
    container: str | None = None
    # 顶层 automatic prompt caching；与 block-level ``cache_control`` 共存，automatic 占用 4 个 breakpoint 之一。
    cache_control: dict[str, Any] | None = None
    # OpenAI Responses prompt-prefix affinity key. Provider capability gates
    # this field before any upstream request is built.
    prompt_cache_key: str | None = None
    # Anthropic 原生 structured outputs / effort（``{"effort": "...", "format": {"type": "json_schema", "schema": {...}}}``）。
    output_config: dict[str, Any] | None = None
    # 推理地理区域；未指定时使用 workspace 默认值。
    inference_geo: str | None = None

    # ── OpenAI 兼容扩展（非重复字段） ──
    # ``reasoning_effort`` is an *id selector* into the model's
    # ``model_config.thinking_efforts`` menu. The matched option's
    # ``wire`` field drives the upstream payload (string effort, int
    # ``thinking_budget``, etc.). Resolution is lenient (migration 032):
    # when the id is unset or absent from the menu the runtime falls
    # back to the option flagged ``is_default`` (audited, never a 400);
    # when the model has no ``thinking_efforts`` configured the field is
    # silently ignored. See
    # :func:`app.providers.llm.thinking_gating.apply_thinking_effort`.
    # The historical five-tier vocabulary lives in
    # :class:`app.domain.enums.thinking_effort_enum.ThinkingEffort`.
    reasoning_effort: str | None = None
    response_format: dict[str, Any] | None = None
    seed: int | None = None
    frequency_penalty: float | None = None
    presence_penalty: float | None = None
    logprobs: bool | None = None
    top_logprobs: int | None = None

    # ── 控制字段 ──
    stream: bool = False
    stream_options: dict[str, Any] | None = None
