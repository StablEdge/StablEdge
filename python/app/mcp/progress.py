"""宿主 ``/secure/mcp/progress`` 返回的解析（设计 §8.6）：``{update?: {seq, progress, total?, message?}, running}``。

进度只给工具卡看；message 是服务器自报文本，宿主已清洗，这里再清洗一次。
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

from app.mcp.constants import MCP_PROGRESS_MESSAGE_MAX_CHARS
from app.mcp.text_clean import clean_text

UPDATE_KEY = "update"


@dataclass(frozen=True, slots=True)
class McpProgress:
    """宿主记下的最新一条进度（``seq`` 在同一调用内递增）。"""

    seq: int
    progress: float
    total: float | None = None
    message: str = ""


def _finite(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def parse_progress(data: Any, after_seq: int) -> McpProgress | None:
    """取 ``update``；不比 *after_seq* 新或 progress 不是有限数时为 None。"""
    update = data.get(UPDATE_KEY) if isinstance(data, dict) else None
    if not isinstance(update, dict):
        return None
    seq = update.get("seq")
    progress = _finite(update.get("progress"))
    if not isinstance(seq, int) or isinstance(seq, bool) or seq <= after_seq or progress is None:
        return None
    return McpProgress(
        seq=seq,
        progress=progress,
        total=_finite(update.get("total")),
        message=clean_text(update.get("message"), MCP_PROGRESS_MESSAGE_MAX_CHARS, single_line=True),
    )
