"""页面横线提取：表格识别（`pdf_tables`）的边界依据。

只看页面顶层的路径对象：细路径本身算一条横线；段数很少的矩形（带框线表格的单元格）取上下边。
同一 y 上的碎段拼成一条，这样网格表相邻单元格的公共边会合成一条整宽横线。
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from app.tools.pdf_constants import (
    RECT_MAX_SEGMENTS,
    RULE_EXTENT_TOL_PT,
    RULE_JOIN_GAP_PT,
    RULE_MAX_THICKNESS_PT,
    RULE_MIN_LENGTH_PT,
    RULE_SAME_Y_TOL_PT,
    TABLE_MIN_WIDTH_PT,
)


@dataclass(frozen=True, slots=True)
class HRule:
    """一条横线：纵坐标与左右端点（PDF 用户空间，单位 point）。"""

    y: float
    x0: float
    x1: float

    @property
    def width(self) -> float:
        return self.x1 - self.x0


def merge_rules(pieces: Sequence[HRule]) -> list[HRule]:
    """y 相近的横线归为一条，再把同一 y 上首尾相接的段拼起来；结果自上而下。"""
    merged: list[HRule] = []
    ordered = sorted(pieces, key=lambda rule: -rule.y)
    start = 0
    while start < len(ordered):
        end = start + 1
        while end < len(ordered) and ordered[start].y - ordered[end].y <= RULE_SAME_Y_TOL_PT:
            end += 1
        group = sorted(ordered[start:end], key=lambda rule: rule.x0)
        y = sum(rule.y for rule in group) / len(group)
        x0, x1 = group[0].x0, group[0].x1
        for rule in group[1:]:
            if rule.x0 <= x1 + RULE_JOIN_GAP_PT:
                x1 = max(x1, rule.x1)
            else:
                merged.append(HRule(y, x0, x1))
                x0, x1 = rule.x0, rule.x1
        merged.append(HRule(y, x0, x1))
        start = end
    return merged


def extract_rules(page: Any) -> list[HRule]:
    """页面顶层路径对象里的横线（细线本身，或矩形的上下边），已合并。

    不下钻 Form XObject：子对象的外框是相对表单的坐标，混用会把横线放错位置；
    这类页面识别不到表格，按纯文本输出。
    """
    import pypdfium2.raw as pdfium_raw

    pieces: list[HRule] = []
    for obj in page.get_objects(filter=[pdfium_raw.FPDF_PAGEOBJ_PATH], max_depth=1):
        left, bottom, right, top = obj.get_bounds()
        if right - left < RULE_MIN_LENGTH_PT:
            continue
        if top - bottom <= RULE_MAX_THICKNESS_PT:
            pieces.append(HRule((top + bottom) / 2, left, right))
        elif pdfium_raw.FPDFPath_CountSegments(obj.raw) <= RECT_MAX_SEGMENTS:
            pieces.extend((HRule(top, left, right), HRule(bottom, left, right)))
    return merge_rules(pieces)


def rule_groups(rules: Sequence[HRule]) -> list[list[HRule]]:
    """左右端点一致的整宽横线分组，每组自上而下、至少两条——每组是一张或几张候选表格。"""
    groups: list[list[HRule]] = []
    for rule in sorted((r for r in rules if r.width >= TABLE_MIN_WIDTH_PT), key=lambda r: -r.y):
        for group in groups:
            ref = group[0]
            if abs(ref.x0 - rule.x0) <= RULE_EXTENT_TOL_PT and abs(ref.x1 - rule.x1) <= RULE_EXTENT_TOL_PT:
                group.append(rule)
                break
        else:
            groups.append([rule])
    return [group for group in groups if len(group) > 1]
