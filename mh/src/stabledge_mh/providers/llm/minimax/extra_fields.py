"""MiniMax 专属请求字段审计与校验。

从 ``chat_completions_adapter.py`` 拆出，承载 MiniMax 专属字段处理：
  * ``thinking``：接受 ``{"type": "adaptive" | "disabled"}``。
  * ``reasoning_split``：true 时分离思考过程到 ``reasoning_content``。
  * ``mask_sensitive_info``：true 时自动屏蔽输出中的敏感信息。
"""
from __future__ import annotations

from typing import Any

from .constants import (
    REQ_KEY_MASK_SENSITIVE_INFO,
    REQ_KEY_REASONING_SPLIT,
    REQ_KEY_THINKING,
    THINKING_KEY_TYPE,
    THINKING_TYPE_ADAPTIVE,
    THINKING_TYPE_DISABLED,
)

_VALID_THINKING_TYPES: frozenset[str] = frozenset(
    {THINKING_TYPE_ADAPTIVE, THINKING_TYPE_DISABLED}
)


def apply_thinking(
    body: dict[str, Any],
    thinking: dict[str, Any] | None,
) -> None:
    """Apply MiniMax ``thinking`` field to the request body if valid."""
    if thinking is None:
        return
    if not isinstance(thinking, dict):
        return
    t_type = str(thinking.get(THINKING_KEY_TYPE, "")).lower()
    if t_type not in _VALID_THINKING_TYPES:
        return
    body[REQ_KEY_THINKING] = {THINKING_KEY_TYPE: t_type}


def apply_reasoning_split(
    body: dict[str, Any],
    reasoning_split: bool | None,
) -> None:
    """Apply MiniMax ``reasoning_split`` field to the request body."""
    if reasoning_split is None:
        return
    body[REQ_KEY_REASONING_SPLIT] = reasoning_split


def apply_mask_sensitive_info(
    body: dict[str, Any],
    mask_sensitive_info: bool | None,
) -> None:
    """Apply MiniMax ``mask_sensitive_info`` field to the request body."""
    if mask_sensitive_info is None:
        return
    body[REQ_KEY_MASK_SENSITIVE_INFO] = mask_sensitive_info
