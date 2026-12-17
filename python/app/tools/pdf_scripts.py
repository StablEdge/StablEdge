"""上下标识别与 ASCII 写法（`10^20`、`H_2`、`h_{t−1}`）。

pdfium 的整页文本把上标和正文拼在一起（`1.0·10²⁰` 变成 `1.0·1020`，差 20 个数量级），
这里按"字号比同一行正文小 + 基线偏离正文基线"把它们找回来。判据（阈值见 `pdf_constants`）：

1. 以 pdfium 的一行为单位，占本行字符至少 `SCRIPT_BODY_MIN_SHARE` 的最大字号是正文字号，
   正文字号字符的基线中位数是正文基线；
2. 候选字符字号 ≤ 正文 × `SCRIPT_MAX_SIZE_RATIO`，且基线偏移在
   [`SCRIPT_MIN_SHIFT_RATIO`, `SCRIPT_MAX_SHIFT_RATIO`] × 正文字号之间，向上为上标、向下为下标；
3. 连续的同类候选组成一段，这段前面必须紧贴一个非空白字符（间隙 ≤ `SCRIPT_MAX_GAP_RATIO` × 正文字号）；
4. 整段都是 `SCRIPT_PLAIN_MARKS` 里的符号（∗ † ‡ 等脚注 / 作者标记）时保持原样；
5. pdfium 偶尔把上下标单独切成一行（"孤行"）：孤行全是小字号、紧贴上一行末字符且偏移合规时同样
   算上下标，并去掉它前后多出来的换行（`O(n` / `2` / `· d)` → `O(n^2 · d)`）。上一行末字符必须是
   字母数字或 `SCRIPT_ORPHAN_BASE_EXTRA` 里的右括号：根号后面的分子同样是"紧贴的小字"，但不是上标。

不会误伤的正常小字：整行都是小字号的脚注正文（它自己就是该行的正文字号）；行首的脚注编号
（前面没有可依附的字符）；与正文同基线的小字（small caps、小号单位，偏移不够）。
"""

from __future__ import annotations

import statistics
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Literal

from app.tools.pdf_chars import PdfChar, dominant_size
from app.tools.pdf_constants import (
    ROW_BASELINE_TOL_EM,
    SCRIPT_BODY_MIN_SHARE,
    SCRIPT_BODY_SIZE_TOL,
    SCRIPT_GROUP_CLOSE,
    SCRIPT_GROUP_OPEN,
    SCRIPT_JOIN_SPACE_EM,
    SCRIPT_MAX_GAP_RATIO,
    SCRIPT_MAX_SHIFT_RATIO,
    SCRIPT_MAX_SIZE_RATIO,
    SCRIPT_MIN_SHIFT_RATIO,
    SCRIPT_ORPHAN_BASE_EXTRA,
    SCRIPT_ORPHAN_MAX_CHARS,
    SCRIPT_PLAIN_MARKS,
    SUBSCRIPT_MARK,
    SUPERSCRIPT_MARK,
)

ScriptKind = Literal["sup", "sub"]
_MARKS: dict[ScriptKind, str] = {"sup": SUPERSCRIPT_MARK, "sub": SUBSCRIPT_MARK}


@dataclass
class ScriptInfo:
    """识别结果，键都是 pdfium 字符序号。

    - `marks`：上 / 下标字符；
    - `baselines`：上下标所依附的正文基线——表格按基线分行，上标按自身基线会被拆成单独一行；
    - `joins`：孤行接回时要替换掉的换行字符 → 替换文本（空串或一个空格）。
    """

    marks: dict[int, ScriptKind] = field(default_factory=dict)
    baselines: dict[int, float] = field(default_factory=dict)
    joins: dict[int, str] = field(default_factory=dict)

    def baseline(self, char: PdfChar) -> float:
        return self.baselines.get(char.index, char.y)


@dataclass(frozen=True, slots=True)
class _Line:
    chars: list[PdfChar]
    breaks: list[PdfChar]
    solid: list[PdfChar]
    body_size: float
    baseline: float


def _body_size(solid: Sequence[PdfChar]) -> float:
    """占本行字符至少 `SCRIPT_BODY_MIN_SHARE` 的最大字号；都不够就退回众数字号。"""
    for size in sorted({char.size for char in solid}, reverse=True):
        share = sum(1 for char in solid if abs(char.size - size) <= size * SCRIPT_BODY_SIZE_TOL)
        if share >= len(solid) * SCRIPT_BODY_MIN_SHARE:
            return size
    return dominant_size(solid)


def _make_line(chars: list[PdfChar], breaks: list[PdfChar]) -> _Line | None:
    solid = [char for char in chars if not char.is_space]
    if not solid:
        return None
    size = _body_size(solid)
    body = [char for char in solid if abs(char.size - size) <= size * SCRIPT_BODY_SIZE_TOL]
    return _Line(chars, breaks, solid, size, statistics.median(char.y for char in body))


def _kind(shift: float, size: float, body_size: float) -> ScriptKind | None:
    if size > body_size * SCRIPT_MAX_SIZE_RATIO:
        return None
    if not body_size * SCRIPT_MIN_SHIFT_RATIO <= abs(shift) <= body_size * SCRIPT_MAX_SHIFT_RATIO:
        return None
    return "sup" if shift > 0 else "sub"


def _runs(kinds: Sequence[ScriptKind | None]) -> list[tuple[int, int, ScriptKind]]:
    """连续同类候选的 `[start, end)` 区间。"""
    runs: list[tuple[int, int, ScriptKind]] = []
    start = 0
    while start < len(kinds):
        end = start + 1
        while end < len(kinds) and kinds[end] == kinds[start]:
            end += 1
        kind = kinds[start]
        if kind is not None:
            runs.append((start, end, kind))
        start = end
    return runs


def _mark(chars: Sequence[PdfChar], kind: ScriptKind, baseline: float, info: ScriptInfo) -> None:
    for char in chars:
        info.marks[char.index] = kind
        info.baselines[char.index] = baseline


def _scan_line(line: _Line, info: ScriptInfo) -> None:
    kinds = [None if char.is_space else _kind(char.y - line.baseline, char.size, line.body_size) for char in line.chars]
    # 没被改写的候选（行首脚注号、† 等标记）也归到正文基线，否则表格分行时它们会自成一行。
    info.baselines.update((char.index, line.baseline) for char, kind in zip(line.chars, kinds, strict=True) if kind)
    for start, end, kind in _runs(kinds):
        run = line.chars[start:end]
        if start == 0 or all(char.text in SCRIPT_PLAIN_MARKS for char in run):
            continue
        prev = line.chars[start - 1]
        if not prev.is_space and run[0].left - prev.right <= line.body_size * SCRIPT_MAX_GAP_RATIO:
            _mark(run, kind, line.baseline, info)


def _join_orphan(prev: _Line, line: _Line, nxt: _Line | None, info: ScriptInfo) -> None:
    """孤行：整行小字号、紧贴上一行末字符且偏移合规 → 整行是上一行末字符的上下标。"""
    if len(line.solid) > SCRIPT_ORPHAN_MAX_CHARS or any(char.index in info.marks for char in line.solid):
        return
    if all(char.text in SCRIPT_PLAIN_MARKS for char in line.solid):
        return
    base, first, body = prev.solid[-1], line.solid[0], prev.body_size
    if not (base.text.isalnum() or base.text in SCRIPT_ORPHAN_BASE_EXTRA):
        return
    if abs(first.left - base.right) > body * SCRIPT_MAX_GAP_RATIO:
        return
    kinds = {_kind(char.y - prev.baseline, char.size, body) for char in line.solid}
    if len(kinds) != 1 or None in kinds:
        return
    _mark(line.solid, kinds.pop(), prev.baseline, info)
    info.joins.update(dict.fromkeys((char.index for char in prev.breaks), ""))
    if nxt is None or abs(nxt.baseline - prev.baseline) > body * ROW_BASELINE_TOL_EM:
        return
    gap = nxt.solid[0].left - line.solid[-1].right
    if 0 <= gap <= body * SCRIPT_MAX_GAP_RATIO:
        joins = [" " if gap > body * SCRIPT_JOIN_SPACE_EM else ""] + [""] * (len(line.breaks) - 1)
        info.joins.update(zip((char.index for char in line.breaks), joins, strict=True))


def detect_scripts(lines: Sequence[tuple[list[PdfChar], list[PdfChar]]]) -> ScriptInfo:
    """逐行识别上下标，再接回孤行；`lines` 来自 `pdf_chars.split_lines`。"""
    info = ScriptInfo()
    parsed = [line for line in (_make_line(chars, breaks) for chars, breaks in lines) if line is not None]
    for line in parsed:
        _scan_line(line, info)
    for pos in range(1, len(parsed)):
        nxt = parsed[pos + 1] if pos + 1 < len(parsed) else None
        _join_orphan(parsed[pos - 1], parsed[pos], nxt, info)
    return info


def _needs_group(body: str, follower: PdfChar | None, info: ScriptInfo) -> bool:
    """含非字母数字（`t−1`、`(pos,2i)`）或后面紧跟字母数字时加花括号，否则 `x^2y`、`h_t−1` 有歧义。"""
    if not body.isalnum():
        return True
    return follower is not None and follower.text.isalnum() and follower.index not in info.marks


def render_chars(chars: Sequence[PdfChar], info: ScriptInfo) -> str:
    """把字符序列拼成文本：上下标段写成 `^20` / `_2` / `^{−9}`，孤行多出的换行按 `joins` 替换。"""
    out: list[str] = []
    pos = 0
    while pos < len(chars):
        char = chars[pos]
        kind = info.marks.get(char.index)
        if kind is None:
            out.append(info.joins.get(char.index, char.text))
            pos += 1
            continue
        end = pos + 1
        while end < len(chars) and info.marks.get(chars[end].index) == kind:
            end += 1
        body = "".join(c.text for c in chars[pos:end])
        if _needs_group(body, chars[end] if end < len(chars) else None, info):
            body = f"{SCRIPT_GROUP_OPEN}{body}{SCRIPT_GROUP_CLOSE}"
        out.append(_MARKS[kind] + body)
        pos = end
    return "".join(out)
