"""逐字符读取 pdfium 文本层：字符、字号、基线原点、字形框。

`get_text_bounded()` 只给一整串文本，看不到字号和坐标，所以表格的空单元格、上下标都会被
压平。这里按 pdfium 的字符序号逐个取度量，并与整页文本做对齐——版面增强只在"增强前的
文本与旧输出逐字一致"时才生效，对不齐就整页回退旧输出，保证不退化。
"""

from __future__ import annotations

import ctypes
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

#: UTF-16 代理对的范围：pdfium 把 BMP 以外的字符拆成两个字符序号，需要拼回一个码点。
_HIGH_SURROGATE = range(0xD800, 0xDC00)
_LOW_SURROGATE = range(0xDC00, 0xE000)
_SURROGATE_BASE = 0x10000
_SURROGATE_SHIFT = 10
_NEWLINES = frozenset("\r\n")


@dataclass(frozen=True, slots=True)
class PdfChar:
    """一个字符的度量。坐标是 PDF 用户空间（原点左下、y 向上，单位 point）。"""

    index: int
    text: str
    size: float
    x: float
    y: float
    left: float
    right: float
    bottom: float
    top: float

    @property
    def is_space(self) -> bool:
        return self.text.isspace()

    @property
    def center_x(self) -> float:
        return (self.left + self.right) / 2

    @property
    def center_y(self) -> float:
        return (self.bottom + self.top) / 2


def _code_point(raw: Any, handle: Any, index: int, count: int) -> tuple[str, int]:
    """返回 `(字符, 占用的字符序号数)`；代理对拼成一个字符、占两个序号。"""
    code = raw.FPDFText_GetUnicode(handle, index)
    if code in _HIGH_SURROGATE and index + 1 < count:
        low = raw.FPDFText_GetUnicode(handle, index + 1)
        if low in _LOW_SURROGATE:
            joined = _SURROGATE_BASE + ((code - _HIGH_SURROGATE.start) << _SURROGATE_SHIFT)
            return chr(joined + low - _LOW_SURROGATE.start), 2
    return chr(code), 1


def load_chars(textpage: Any) -> list[PdfChar]:
    """按 pdfium 字符序号（即它的阅读顺序）读出整页字符，含它生成的空格与换行。"""
    import pypdfium2.raw as pdfium_raw

    handle = textpage.raw
    count = pdfium_raw.FPDFText_CountChars(handle)
    ox, oy = ctypes.c_double(), ctypes.c_double()
    left, right, bottom, top = (ctypes.c_double() for _ in range(4))
    chars: list[PdfChar] = []
    index = 0
    while index < count:
        text, width = _code_point(pdfium_raw, handle, index, count)
        pdfium_raw.FPDFText_GetCharOrigin(handle, index, ox, oy)
        pdfium_raw.FPDFText_GetCharBox(handle, index, left, right, bottom, top)
        chars.append(
            PdfChar(
                index=index,
                text=text,
                size=pdfium_raw.FPDFText_GetFontSize(handle, index),
                x=ox.value,
                y=oy.value,
                left=left.value,
                right=right.value,
                bottom=bottom.value,
                top=top.value,
            )
        )
        index += width
    return chars


def align_chars(chars: Sequence[PdfChar], bounded: str) -> list[PdfChar] | None:
    """挑出构成 `bounded`（`get_text_bounded()` 原文）的那些字符，顺序不变。

    逐字符流比整页文本多出的只应是 pdfium 生成的空白（实测是多余的 CRLF）或不可打印的控制符；
    出现别的差异说明两者不是同一份文本，返回 None 让调用方整页回退。
    """
    kept: list[PdfChar] = []
    cursor = 0
    for char in chars:
        if cursor < len(bounded) and bounded[cursor] == char.text:
            kept.append(char)
            cursor += 1
        elif char.text.isprintable() and not char.is_space:
            return None
    return kept if cursor == len(bounded) else None


def split_lines(chars: Sequence[PdfChar]) -> list[tuple[list[PdfChar], list[PdfChar]]]:
    """按 pdfium 插入的换行把字符流切成行：`(行内字符（含空格）, 紧随其后的换行字符)`。"""
    lines: list[tuple[list[PdfChar], list[PdfChar]]] = []
    for char in chars:
        if char.text in _NEWLINES:
            if lines:
                lines[-1][1].append(char)
        elif not lines or lines[-1][1]:
            lines.append(([char], []))
        else:
            lines[-1][0].append(char)
    return lines


def dominant_size(chars: Sequence[PdfChar]) -> float:
    """出现字符最多的字号（并列取较大者）——即这一组字符的"正文字号"。"""
    counts = Counter(char.size for char in chars if not char.is_space)
    if not counts:
        return 0.0
    return max(counts, key=lambda size: (counts[size], size))
