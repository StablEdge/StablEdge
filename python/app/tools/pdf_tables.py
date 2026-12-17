"""带横线的表格 → Markdown 表格。

pdfium 的整页文本把一行单元格拼成一串，空单元格直接消失、多行表头与数据对不上。这里只识别
**有横线界定**的表格（booktabs 三线表、带框线的网格表；横线见 `pdf_rules`），流程：

1. 左右端点一致的"整宽横线"归为一组，相邻两条之间是一条"带"；带内多数文字行能切出 ≥2 个单元格
   才算表格带，连续的表格带组成一张表（两张表之间的 caption 是单段文字，会把它们隔开）。
2. 第一、二条整宽横线之间的文字行是表头（多于 `TABLE_HEADER_MAX_ROWS` 行就放弃整张表）；只有一条带时
   首行是表头。列由数据行单元格的对齐位置决定（`pdf_columns`），空单元格保留为空；列间距太窄、被并成
   一段的相邻单元格按列的对齐位置切开，切点只落在词间空隙上。最满的一行填不到
   `TABLE_MIN_FULLEST_ROW_RATIO` 的列（公式括号、多行单元格被切成碎列）时放弃整张表。
3. 多行表头按列从上到下拼成列名；表头下方的局部横线（\\cmidrule）决定它跨哪几列，
   例如上一行「BLEU」跨两列、下一行「EN-DE」「EN-FR」→「BLEU EN-DE」「BLEU EN-FR」。
   "表头"行里一半以上是带小数的数值时，它其实是数据行，同样放弃。
4. 表格的字符必须是 pdfium 阅读顺序里连续的一段（中间不夹别处的正文），调用方才能原位替换；
   否则、或表头有歧义、列数不足时，这张表不输出，由调用方保留纯文本。
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass

from app.tools.pdf_chars import PdfChar, dominant_size
from app.tools.pdf_columns import ColumnLayout, Span, assign_columns, nearest_column, overlaps, split_across
from app.tools.pdf_constants import (
    CELL_GAP_EM,
    CMIDRULE_MAX_DROP_EM,
    CMIDRULE_MAX_WIDTH_RATIO,
    ROW_BASELINE_TOL_EM,
    RULE_EXTENT_TOL_PT,
    TABLE_DECIMAL_CELL_PATTERN,
    TABLE_HEADER_MAX_ROWS,
    TABLE_MIN_COLUMNS,
    TABLE_MIN_DATA_ROWS,
    TABLE_MIN_FULLEST_ROW_RATIO,
    TABLE_SEPARATOR_CELL,
    TABLE_SPLIT_MIN_GAP_EM,
)
from app.tools.pdf_rules import HRule, rule_groups
from app.tools.pdf_scripts import ScriptInfo, render_chars

Row = list[PdfChar]
_DECIMAL_CELL = re.compile(TABLE_DECIMAL_CELL_PATTERN)


@dataclass(frozen=True, slots=True)
class TableBlock:
    """识别出的一张表：在字符流里占 `[first_index, last_index]`（pdfium 字符序号，闭区间）。"""

    first_index: int
    last_index: int
    markdown: str


@dataclass(frozen=True, slots=True)
class _Band:
    upper: HRule
    lower: HRule
    rows: list[Row]


@dataclass(frozen=True, slots=True)
class _Page:
    """一页的字符流：`kept` 是与整页文本对齐后的字符，`position` 是字符序号 → 在 `kept` 里的下标。"""

    kept: Sequence[PdfChar]
    position: dict[int, int]
    info: ScriptInfo


def _rows(chars: Sequence[PdfChar], info: ScriptInfo) -> list[Row]:
    """按（上下标归位后的）基线把字符分行，自上而下。"""
    rows: list[Row] = []
    anchor = 0.0
    for char in sorted(chars, key=lambda c: -info.baseline(c)):
        baseline = info.baseline(char)
        if rows and anchor - baseline <= ROW_BASELINE_TOL_EM * max(char.size, rows[-1][0].size):
            rows[-1].append(char)
        else:
            rows.append([char])
            anchor = baseline
    return rows


def _segments(row: Row) -> list[Row]:
    """按大间隙把一行切成单元格，自左而右。"""
    gap = CELL_GAP_EM * dominant_size(row)
    ordered = sorted(row, key=lambda c: c.left)
    segments: list[Row] = [[ordered[0]]]
    right = ordered[0].right
    for char in ordered[1:]:
        if char.left - right > gap:
            segments.append([char])
        else:
            segments[-1].append(char)
        right = max(right, char.right)
    return segments


def _span(segment: Row) -> Span:
    return min(c.left for c in segment), max(c.right for c in segment)


def _bands(group: list[HRule], solid: Sequence[PdfChar], info: ScriptInfo) -> list[_Band]:
    x0, x1 = group[0].x0 - RULE_EXTENT_TOL_PT, group[0].x1 + RULE_EXTENT_TOL_PT
    inside = [c for c in solid if x0 <= c.center_x <= x1]
    bands: list[_Band] = []
    for upper, lower in zip(group, group[1:], strict=False):
        chars = [c for c in inside if lower.y < c.center_y < upper.y]
        bands.append(_Band(upper, lower, _rows(chars, info)))
    return bands


def _is_tabular(band: _Band) -> bool:
    multi = sum(1 for row in band.rows if len(_segments(row)) > 1)
    return not band.rows or multi * 2 >= len(band.rows)


def _chains(bands: list[_Band]) -> list[list[_Band]]:
    """连续的表格带（含空带）组成一张表；首尾的空带去掉。"""
    chains: list[list[_Band]] = []
    current: list[_Band] = []
    for band in [*bands, None]:
        if band is not None and _is_tabular(band):
            current.append(band)
            continue
        while current and not current[-1].rows:
            current.pop()
        while current and not current[0].rows:
            current.pop(0)
        if current:
            chains.append(current)
        current = []
    return chains


def _header_span(segment: Row, columns: list[Span], partials: Sequence[HRule], info: ScriptInfo) -> list[int]:
    """表头单元格跨哪几列：先看紧贴其下的局部横线，再看水平重叠，都没有就取最近的一列。"""
    left, right = _span(segment)
    baseline = info.baseline(segment[0])
    drop = CMIDRULE_MAX_DROP_EM * dominant_size(segment)
    for rule in partials:
        if baseline - drop <= rule.y < baseline and rule.x0 < right and left < rule.x1:
            under = [i for i, (a, b) in enumerate(columns) if rule.x0 <= (a + b) / 2 <= rule.x1]
            if under:
                return under
    overlap = [i for i, column in enumerate(columns) if overlaps(column, (left, right))]
    return overlap or [nearest_column(columns, (left + right) / 2)]


def _cell_text(segment: Row, page: _Page) -> str:
    """单元格文本：按阅读顺序取它的字符和夹在其间的空白，上下标照常改写，`|` 转义。"""
    members = {c.index for c in segment}
    first = min(page.position[i] for i in members)
    last = max(page.position[i] for i in members)
    chars = [c for c in page.kept[first : last + 1] if c.index in members or c.is_space]
    return " ".join(render_chars(chars, page.info).split()).replace("|", "\\|")


def _header_names(rows: list[Row], columns: list[Span], partials: Sequence[HRule], page: _Page) -> list[str] | None:
    """多行表头逐列自上而下拼成列名。

    同一行里两个单元格争同一列、或某行一半以上是带小数的数值（其实是数据行）时视为识别失败。
    """
    parts: list[list[str]] = [[] for _ in columns]
    for row in rows:
        taken: set[int] = set()
        segments = _segments(row)
        texts = [_cell_text(segment, page) for segment in segments]
        decimals = sum(1 for text in texts if _DECIMAL_CELL.fullmatch(text))
        if decimals and decimals * 2 >= len(texts):
            return None
        for segment, text in zip(segments, texts, strict=True):
            span = _header_span(segment, columns, partials, page.info)
            if taken.intersection(span):
                return None
            taken.update(span)
            for col in span:
                if not parts[col] or parts[col][-1] != text:
                    parts[col].append(text)
    return [" ".join(p) for p in parts]


def _pieces(segment: Row, layout: ColumnLayout, placed: int) -> list[tuple[int, Row]]:
    """跨多列的单元格能按列切开就切开（见 `split_across`），否则整段放进它覆盖的最左一列。"""
    if sum(1 for core in layout.cores if overlaps(core, _span(segment))) < 2:
        return [(placed, segment)]
    ordered = sorted(segment, key=lambda c: c.left)
    min_gap = TABLE_SPLIT_MIN_GAP_EM * dominant_size(segment)
    pieces = split_across([(c.left, c.right) for c in ordered], layout, min_gap)
    if pieces is None:
        return [(placed, segment)]
    return [(col, [ordered[pos] for pos in members]) for col, members in pieces]


def _data_rows(rows: list[list[Row]], layout: ColumnLayout, page: _Page) -> list[list[str]]:
    """数据行按列落位（`layout.placed` 与展平后的单元格一一对应）；没有内容的列留空串。"""
    result: list[list[str]] = []
    cursor = 0
    for segments in rows:
        cells: list[list[str]] = [[] for _ in layout.cores]
        for segment in segments:
            for col, chars in _pieces(segment, layout, layout.placed[cursor]):
                cells[col].append(_cell_text(chars, page))
            cursor += 1
        result.append([" ".join(cell) for cell in cells])
    return result


def _markdown_row(cells: Sequence[str]) -> str:
    return "|" + "|".join(f" {cell} " if cell else " " for cell in cells) + "|"


def _contiguous(members: set[int], page: _Page) -> tuple[int, int] | None:
    """表格字符在阅读顺序里首尾之间若夹着别处的文字，原位替换会吞掉它，返回 None。"""
    first = min(page.position[i] for i in members)
    last = max(page.position[i] for i in members)
    for char in page.kept[first : last + 1]:
        if not char.is_space and char.index not in members:
            return None
    return page.kept[first].index, page.kept[last].index


def _partials(band: _Band, rules: Sequence[HRule]) -> list[HRule]:
    """表头带里的局部横线（\\cmidrule）。"""
    x0, x1 = band.upper.x0 - RULE_EXTENT_TOL_PT, band.upper.x1 + RULE_EXTENT_TOL_PT
    limit = band.upper.width * CMIDRULE_MAX_WIDTH_RATIO
    return [r for r in rules if r.width < limit and band.lower.y < r.y < band.upper.y and x0 <= r.x0 and r.x1 <= x1]


def _build(chain: list[_Band], rules: Sequence[HRule], page: _Page) -> TableBlock | None:
    filled = [band for band in chain if band.rows]
    if len(filled) > 1:
        header, data = filled[0].rows, [row for band in filled[1:] for row in band.rows]
        if len(header) > TABLE_HEADER_MAX_ROWS:
            return None
    else:
        header, data = filled[0].rows[:1], filled[0].rows[1:]
    if len(data) < TABLE_MIN_DATA_ROWS:
        return None
    data_segments = [_segments(row) for row in data]
    layout = assign_columns([_span(seg) for segments in data_segments for seg in segments])
    columns = layout.cores
    if len(columns) < TABLE_MIN_COLUMNS:
        return None
    cells = _data_rows(data_segments, layout, page)
    if max(sum(1 for cell in row if cell) for row in cells) < len(columns) * TABLE_MIN_FULLEST_ROW_RATIO:
        return None
    names = _header_names(header, columns, _partials(filled[0], rules), page)
    if names is None:
        return None
    bounds = _contiguous({c.index for row in [*header, *data] for c in row}, page)
    if bounds is None:
        return None
    lines = [_markdown_row(names), _markdown_row([TABLE_SEPARATOR_CELL] * len(columns))]
    lines.extend(_markdown_row(row) for row in cells)
    return TableBlock(bounds[0], bounds[1], "\n".join(lines))


def find_tables(kept: Sequence[PdfChar], rules: Sequence[HRule], info: ScriptInfo) -> list[TableBlock]:
    """识别一页里的横线表格，按阅读顺序返回、互不重叠。`kept` 来自 `pdf_chars.align_chars`。"""
    page = _Page(kept, {c.index: pos for pos, c in enumerate(kept)}, info)
    solid = [c for c in kept if not c.is_space]
    blocks: list[TableBlock] = []
    for group in rule_groups(rules):
        for chain in _chains(_bands(group, solid, info)):
            block = _build(chain, rules, page)
            if block is not None:
                blocks.append(block)
    result: list[TableBlock] = []
    for block in sorted(blocks, key=lambda b: b.first_index):
        if not result or block.first_index > result[-1].last_index:
            result.append(block)
    return result
