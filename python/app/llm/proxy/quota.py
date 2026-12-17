"""StablEdge Me 的额度 / 结算事件：Me 不走团队版额度与结算，流里不会有这些事件。

导出公开树时由 export/me-strip.list 的 [replace] 换成 `quota.py`；团队版的实现不进公开树。
"""

from __future__ import annotations

from typing import Any

from app.primitives.outputs import ChatGenerationChunk


def enterprise_quota_chunk_from_event(event: dict[str, Any]) -> ChatGenerationChunk | None:
    return None


def settlement_chunk_from_event(event: dict[str, Any]) -> ChatGenerationChunk | None:
    return None


def accounting_pending_chunk_from_error(exc: BaseException) -> ChatGenerationChunk | None:
    return None
