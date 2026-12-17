"""`pdf_read` query 模式的命中上下文。

命中行前后各取 `SEARCH_CONTEXT_LINES` 行。命中的是 Markdown 表格的数据行、而表头不在这个窗口里时，
把表头行和分隔行补到上下文最前面：只看到 `| 24.6 | 39.92 |` 模型分不清哪一列是什么。
补上的两行加剩下的数据行仍是一张合法的 Markdown 表。
"""

from __future__ import annotations

from collections.abc import Sequence

from app.tools.pdf_constants import SEARCH_CONTEXT_LINES

_TABLE_LINE_PREFIX = "|"
_SEPARATOR_CHARS = frozenset("|- ")


def _is_separator(line: str) -> bool:
    return line.startswith(_TABLE_LINE_PREFIX) and "-" in line and set(line) <= _SEPARATOR_CHARS


def table_header_index(lines: Sequence[str], index: int) -> int | None:
    """`lines[index]` 所在 Markdown 表格的表头行下标；不在表格里（或上方找不到分隔行）时返回 None。"""
    if not lines[index].startswith(_TABLE_LINE_PREFIX):
        return None
    first = index
    while first > 0 and lines[first - 1].startswith(_TABLE_LINE_PREFIX):
        first -= 1
    if first + 1 < len(lines) and _is_separator(lines[first + 1]):
        return first
    return None


def match_context(lines: Sequence[str], index: int) -> str:
    """命中行的上下文文本；表格行的表头不在窗口里时补在最前面。"""
    start = max(0, index - SEARCH_CONTEXT_LINES)
    end = min(len(lines), index + SEARCH_CONTEXT_LINES + 1)
    context = list(lines[start:end])
    header = table_header_index(lines, index)
    if header is not None and header < start:
        context = [*lines[header : min(header + 2, start)], *context]
    return "\n".join(context)
