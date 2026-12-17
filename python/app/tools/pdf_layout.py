"""`pdf_read` 的版面增强：在 pdfium 整页文本的基础上把横线表格换成 Markdown 表、上下标写成 `^` / `_`。

增强是"在旧输出上做局部替换"而不是重新排版：先把逐字符流与 `get_text_bounded()` 原文逐字对齐，
表格以外、上下标以外的文字与旧输出完全相同，阅读顺序也沿用 pdfium 的。任何一步对不上
（对齐失败、表格不连续、表头有歧义、抛异常）都退回旧输出，所以最坏情况是"和以前一样"。

逐字符分析有开销，`LayoutBudget` 限制单页字符数和单次调用的总耗时，超出的页面直接用旧输出。
"""

from __future__ import annotations

import time
from collections.abc import Sequence
from typing import Any

from app.tools.pdf_chars import PdfChar, align_chars, load_chars, split_lines
from app.tools.pdf_constants import LAYOUT_DOC_TIME_BUDGET_S, LAYOUT_PAGE_MAX_CHARS
from app.tools.pdf_rules import extract_rules
from app.tools.pdf_scripts import ScriptInfo, detect_scripts, render_chars
from app.tools.pdf_tables import TableBlock, find_tables

_NEWLINES = ("\r", "\n")


class LayoutBudget:
    """一次 `pdf_read` 调用的版面增强预算：单页字符数上限 + 从创建起算的总时长。"""

    def __init__(self, page_max_chars: int | None = None, seconds: float | None = None) -> None:
        # 默认值在调用时才读模块常量，测试可以 patch 常量而不必改调用方。
        self._page_max_chars = LAYOUT_PAGE_MAX_CHARS if page_max_chars is None else page_max_chars
        budget = LAYOUT_DOC_TIME_BUDGET_S if seconds is None else seconds
        self._deadline = time.monotonic() + budget

    def allows(self, char_count: int) -> bool:
        return char_count <= self._page_max_chars and time.monotonic() < self._deadline


def _assemble(kept: Sequence[PdfChar], info: ScriptInfo, tables: Sequence[TableBlock]) -> str:
    """按阅读顺序拼文本：表格占据的那段字符整体换成 Markdown 表，并保证表格独占若干行。"""
    position = {char.index: pos for pos, char in enumerate(kept)}
    parts: list[str] = []
    cursor = 0
    for table in tables:
        start, end = position[table.first_index], position[table.last_index]
        parts.append(render_chars(kept[cursor:start], info))
        if parts[-1] and not parts[-1].endswith(_NEWLINES):
            parts.append("\n")
        parts.append(table.markdown)
        cursor = end + 1
        if cursor < len(kept) and not kept[cursor].text.startswith(_NEWLINES):
            parts.append("\n")
    parts.append(render_chars(kept[cursor:], info))
    return "".join(parts)


def layout_text(page: Any, textpage: Any, bounded: str) -> str | None:
    """返回增强后的整页文本（未规范化）；没有可增强的内容或任何一步对不上时返回 None。

    Args:
        page: pypdfium2 的页面（取横线用）。
        textpage: 同一页的文本层（逐字符度量）。
        bounded: `textpage.get_text_bounded()` 的原文，增强以它为准逐字对齐。
    """
    kept = align_chars(load_chars(textpage), bounded)
    if kept is None:
        return None
    info = detect_scripts(split_lines(kept))
    rules = extract_rules(page)
    tables = find_tables(kept, rules, info) if rules else []
    if not info.marks and not tables:
        return None
    return _assemble(kept, info, tables)
