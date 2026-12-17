"""search 结果的展示：摘要清洗（去 HTML 与标题标记、按边界截断）、分页提示与索引截断标注。"""

from __future__ import annotations

import html
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from app.knowledge.constants import (
    SEARCH_DEFAULT_PAGE_SIZE,
    SEARCH_HIGHLIGHT_WINDOW_CHARS,
    SEARCH_SNIPPET_MAX_CHARS,
    SNIPPET_BOUNDARY_LOOKBACK,
    SNIPPET_BREAK_CHARS,
    SNIPPET_ELLIPSIS,
)

#: op=list / op=search 条目的 `index_truncated=true`：全文索引被截断（接口文档 §4.5）。
INDEX_TRUNCATED_NOTE = "正文过长，超出部分未进入检索，search 可能漏召回"

_TAG_RE = re.compile(r"<[^>]+>")
#: 行首或空白之后的 1～6 个 `#` 标题标记；后端片段可能已把换行压成空格，所以不只认行首（`C#`、`#标签` 不受影响）。
_HEADING_MARK_RE = re.compile(r"(?:^|(?<=\s))#{1,6}(?=\s|$)", re.MULTILINE)


@dataclass(frozen=True, slots=True)
class Paging:
    total: int | None
    has_more: bool


def paging(data: Mapping[str, Any], page: int, returned: int) -> Paging:
    """后端分页结构 → total / has_more；``returned`` 是过滤前本页条数，total 缺失时据此推断。"""
    total = data.get("total")
    if isinstance(total, int) and not isinstance(total, bool):
        return Paging(total, page * SEARCH_DEFAULT_PAGE_SIZE < total)
    return Paging(None, returned >= SEARCH_DEFAULT_PAGE_SIZE)


def index_note(item: Mapping[str, Any]) -> dict[str, str]:
    """索引被截断的条目补一句说明，否则不占字段。"""
    return {"index_note": INDEX_TRUNCATED_NOTE} if item.get("index_truncated") is True else {}


def _cut_at_boundary(text: str) -> str:
    """在末尾 ``SNIPPET_BOUNDARY_LOOKBACK`` 字内退到最后一个标点（保留）或空白（丢弃）；都没有就原样返回。"""
    floor = max(0, len(text) - SNIPPET_BOUNDARY_LOOKBACK)
    for position in range(len(text) - 1, floor - 1, -1):
        char = text[position]
        if char in SNIPPET_BREAK_CHARS:
            return text[: position + 1]
        if char.isspace():
            return text[:position].rstrip()
    return text


def snippet(value: object, *, from_highlight: bool) -> str:
    """给模型看的单行摘要。``from_highlight`` 为真时，达到后端窗口长度的片段按「结尾已被截断」处理。"""
    plain = html.unescape(_TAG_RE.sub("", str(value or "")))
    clipped_by_backend = from_highlight and len(plain) >= SEARCH_HIGHLIGHT_WINDOW_CHARS
    text = " ".join(_HEADING_MARK_RE.sub("", plain).split())
    if len(text) > SEARCH_SNIPPET_MAX_CHARS:
        head = text[:SEARCH_SNIPPET_MAX_CHARS]
        nxt = text[SEARCH_SNIPPET_MAX_CHARS]
        clean = nxt.isspace() or head[-1].isspace() or head[-1] in SNIPPET_BREAK_CHARS
        return (head if clean else _cut_at_boundary(head)).rstrip() + SNIPPET_ELLIPSIS
    if clipped_by_backend and text:
        return _cut_at_boundary(text) + SNIPPET_ELLIPSIS
    return text
