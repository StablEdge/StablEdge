"""Auto-compaction logic — decides when to trigger conversation compaction."""

from __future__ import annotations

import logging
from typing import Any

from app.agent.context.config import (
    AUTOCOMPACT_TRIGGER_RATIO,
    DEFAULT_CONTEXT_WINDOW,
    MAX_CONSECUTIVE_COMPACT_FAILURES,
    TOKEN_ESTIMATE_DEFAULT_RATIO,
)
from app.agent.context.tokens import token_count_with_estimation
from app.primitives.messages import BaseMessage

logger = logging.getLogger(__name__)

#: 超长报错里上游给出的真实窗口（进程内，按模型 key）；档案窗口偏大时自动压缩按它算。
_KNOWN_WINDOWS: dict[str, int] = {}


def remember_context_window(model_id: str, tokens: int) -> None:
    """记下上游报出的真实窗口（``overflow_compact`` 调用）；非正数忽略。"""
    if model_id and isinstance(tokens, int) and tokens > 0:
        _KNOWN_WINDOWS[model_id] = tokens


def known_context_window(model_id: str, profile_window: Any) -> int:
    """压缩判断用的窗口：档案窗口和已知真实窗口取小；都没有按 ``DEFAULT_CONTEXT_WINDOW``。

    档案里窗口为 None / 0 / 非整数都算没有（``profile.get(key, default)`` 在键存在但为 None 时拿不到默认值）。
    """
    candidates = [
        value
        for value in (profile_window, _KNOWN_WINDOWS.get(model_id))
        if isinstance(value, int) and not isinstance(value, bool) and value > 0
    ]
    return min(candidates) if candidates else DEFAULT_CONTEXT_WINDOW


def get_autocompact_threshold(
    context_window: int = DEFAULT_CONTEXT_WINDOW,
    trigger_ratio: float = AUTOCOMPACT_TRIGGER_RATIO,
) -> int:
    """Return the token count above which auto-compaction should trigger.

    比例口径（问题 2）：用量达窗口 ``AUTOCOMPACT_TRIGGER_RATIO``（85%，即
    剩余 15%）触发。旧固定 13_000 token 预留在大窗口下触发过晚，中文 token
    低估时实际剩余可能不足以完成最后一轮循环。
    """
    return int(context_window * trigger_ratio)


def should_autocompact(
    messages: list[BaseMessage],
    last_api_usage: dict[str, Any] | None = None,
    last_usage_message_index: int = -1,
    *,
    context_window: int = DEFAULT_CONTEXT_WINDOW,
    consecutive_failures: int = 0,
    trigger_ratio: float = AUTOCOMPACT_TRIGGER_RATIO,
    estimate_ratio: float = TOKEN_ESTIMATE_DEFAULT_RATIO,
) -> bool:
    """Return True if the conversation should be compacted.

    Compares the estimated token count against the autocompact threshold; *estimate_ratio* scales the
    part estimated after the usage anchor (``token_calibration``).
    Respects circuit breaker: returns False if too many consecutive failures.
    """
    if consecutive_failures >= MAX_CONSECUTIVE_COMPACT_FAILURES:
        logger.warning(
            "Autocompact circuit breaker open: %d consecutive failures",
            consecutive_failures,
        )
        return False

    threshold = get_autocompact_threshold(context_window, trigger_ratio)
    current = token_count_with_estimation(messages, last_api_usage, last_usage_message_index, estimate_ratio)

    if current >= threshold:
        logger.info(
            "Autocompact triggered: %d tokens >= %d threshold (window=%d)",
            current,
            threshold,
            context_window,
        )
        return True
    return False
