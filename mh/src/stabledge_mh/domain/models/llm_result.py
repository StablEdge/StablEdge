"""统一 LLM 响应 Domain Model — 以 Anthropic Messages API content block 格式为基准。"""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any


@dataclass(slots=True)
class LlmUsage:
    input_tokens: int = 0
    output_tokens: int = 0
    cache_creation_input_tokens: int = 0
    cache_read_input_tokens: int = 0
    reasoning_tokens: int = 0
    raw_usage: dict[str, Any] | None = None


@dataclass(slots=True)
class LlmResult:
    # ── 核心响应（Anthropic Messages 格式） ──
    message_id: str | None
    role: str
    content: list[dict[str, Any]]
    #   {"type": "text",     "text": "..."}
    #   {"type": "thinking", "thinking": "...", "signature": "..."}
    #   {"type": "tool_use", "id": "...", "name": "...", "input": {...}}

    # ── 元信息 ──
    provider: str
    model: str
    stop_reason: str | None
    usage: LlmUsage
    # Anthropic Message 对象固定为 ``"message"``；某些上游可能返回其他字面值。
    type: str = "message"
    # 仅在 ``stop_reason == "stop_sequence"`` 时有值。
    stop_sequence: str | None = None
    service_tier: str | None = None
    # Code Execution Tool container 复用信息：``{"id": "...", "expires_at": "..."}``。
    container: dict[str, Any] | None = None
    # 仅在 ``stop_reason == "refusal"`` 时返回：``{"type": "refusal", "category": "...", "explanation": "..."}``。
    stop_details: dict[str, Any] | None = None
    raw_response: dict[str, Any] | None = None
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class LlmStreamEvent:
    """单个 SSE 事件的标准化表示。"""

    event_type: str
    data: dict[str, Any]


@dataclass(slots=True)
class LlmStreamResult:
    events: AsyncIterator[LlmStreamEvent]
    provider: str
    model: str
    usage: LlmUsage = field(default_factory=LlmUsage)
    metadata: dict[str, Any] = field(default_factory=dict)
