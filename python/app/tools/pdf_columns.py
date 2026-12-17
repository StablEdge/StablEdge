"""表格分列：把数据单元格的水平区间归成列（`pdf_tables` 用）。

同一列的单元格无论左对齐、右对齐、居中还是按小数点对齐，都共享一个 x 位置（对齐边、中线或小数点），
所以"列"就是能被同一条竖线穿过的一组区间。按右端点从小到大做最少刺穿点贪心：每次取尚未归列、
右端点最小的区间，它的右端点穿过的所有区间归为一列。跨列居中的单元格（`\\multicolumn`）
会被它左边那一列先穿过，于是落在它覆盖的最左一列，不会把两列连成一片。
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from app.tools.pdf_constants import TABLE_ALIGN_TOL_PT

Span = tuple[float, float]


def overlaps(a: Span, b: Span) -> bool:
    return a[0] < b[1] and b[0] < a[1]


def union(spans: Sequence[Span]) -> list[Span]:
    """区间求并，结果自左而右。"""
    merged: list[Span] = []
    for left, right in sorted(spans):
        if merged and left <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], right))
        else:
            merged.append((left, right))
    return merged


def nearest_column(columns: Sequence[Span], center: float) -> int:
    return min(range(len(columns)), key=lambda i: abs((columns[i][0] + columns[i][1]) / 2 - center))


def _stab(spans: Sequence[Span]) -> list[int]:
    group_of = [-1] * len(spans)
    groups = 0
    for pos in sorted(range(len(spans)), key=lambda i: spans[i][1]):
        if group_of[pos] >= 0:
            continue
        point = spans[pos][1]
        for other, (left, right) in enumerate(spans):
            if group_of[other] < 0 and left <= point <= right:
                group_of[other] = groups
        groups += 1
    return group_of


def _common(spans: Sequence[Span]) -> Span:
    return max(s[0] for s in spans), min(s[1] for s in spans)


@dataclass(frozen=True, slots=True)
class ColumnLayout:
    """分列结果（列自左而右）。

    - `cores`：每列非跨列单元格的并——跨列单元格不撑大列宽，表头判断跨列时才不会把相邻两列混在一起；
    - `anchors`：每列非跨列单元格的交集，即这一列的对齐位置，用来检验"切开的一段是否真属于这一列"；
    - `placed`：每个输入区间所在的列号。
    """

    cores: list[Span]
    anchors: list[Span]
    placed: list[int]


def assign_columns(spans: Sequence[Span]) -> ColumnLayout:
    """把单元格区间归列。每列全体单元格的交集都含刺穿点（非空）；伸进别列交集的单元格是跨列单元格。"""
    group_of = _stab(spans)
    count = max(group_of, default=-1) + 1
    members = [[s for s, g in zip(spans, group_of, strict=True) if g == group] for group in range(count)]
    commons = [_common(group) for group in members]
    cores: list[Span] = []
    anchors: list[Span] = []
    for group in range(count):
        others = [c for g, c in enumerate(commons) if g != group]
        solo = [s for s in members[group] if not any(overlaps(s, c) for c in others)] or members[group]
        merged = union(solo)
        cores.append((merged[0][0], merged[-1][1]))
        anchors.append(_common(solo))
    order = sorted(range(count), key=lambda g: cores[g])
    rank = {group: pos for pos, group in enumerate(order)}
    return ColumnLayout([cores[g] for g in order], [anchors[g] for g in order], [rank[g] for g in group_of])


def _distance(span: Span, x: float) -> float:
    return max(span[0] - x, 0.0, x - span[1])


def split_across(chars: Sequence[Span], layout: ColumnLayout, min_gap: float) -> list[tuple[int, list[int]]] | None:
    """一段跨多列的文字能否按列切开（列间距太窄、相邻单元格被并成一段的情况）。

    `chars` 是这段文字逐字符的水平区间（自左而右）。每个字符归最近的列核心，列号须从左到右递增，
    切点两侧的间隙至少 `min_gap`（不在单词中间下刀），且切出的每一段都盖住所属列的对齐位置
    （`anchors`，容差 `TABLE_ALIGN_TOL_PT`）。真正的跨列单元格居中摆在两列之间，切出来的段对不上
    任何一列的对齐位置，返回 None 保持整段。
    """
    pieces: list[tuple[int, list[int]]] = []
    for pos, (left, right) in enumerate(chars):
        center = (left + right) / 2
        col = min(range(len(layout.cores)), key=lambda i: _distance(layout.cores[i], center))
        if pieces and col < pieces[-1][0]:
            return None
        if pieces and pieces[-1][0] == col:
            pieces[-1][1].append(pos)
        elif pieces and left - chars[pos - 1][1] < min_gap:
            return None
        else:
            pieces.append((col, [pos]))
    if len(pieces) < 2:
        return None
    for col, members in pieces:
        left, right = chars[members[0]][0], max(chars[m][1] for m in members)
        anchor_left, anchor_right = layout.anchors[col]
        if left > anchor_left + TABLE_ALIGN_TOL_PT or right < anchor_right - TABLE_ALIGN_TOL_PT:
            return None
    return pieces
