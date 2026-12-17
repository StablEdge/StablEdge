"""测试用的 PDF 固件生成器（只给测试与对比脚本用，生产代码不导入）。

固件现场用 pypdfium2 生成，而不是往仓库里放二进制样本：样本内容一眼可读，
改断言时不必去猜一个 PDF 里到底写了什么。几类形态覆盖 `pdf_read` 的各条分支：
有文字层（单页 / 多页）、只有图片没有文字层（模拟扫描件）、带框线的表格，
以及按坐标摆放、带字号 / 基线抬升和横线的版面（三线表、上下标，版面增强用）。

只用 PDF 标准 14 字体（Helvetica），所以文字限 ASCII；CJK 的抽取效果由对比
脚本在真实样本上验证，不在单测里造字体。
"""

from __future__ import annotations

import ctypes
import io
from collections.abc import Sequence

#: US Letter，单位为 PDF point（1/72 英寸）。
PAGE_WIDTH_PT = 612
PAGE_HEIGHT_PT = 792
_MARGIN_PT = 72
_FONT_NAME = b"Helvetica"
_FONT_SIZE_PT = 12.0
_LINE_HEIGHT_PT = 18
#: 模拟扫描件的位图尺寸（像素）与在页面上占的区域（point）。
_SCAN_IMAGE_PX = (400, 300)
_SCAN_IMAGE_PT = (400, 300)
_SCAN_IMAGE_FILL = (180, 180, 180)
_TABLE_CELL_WIDTH_PT = 120
_TABLE_CELL_HEIGHT_PT = 24
_TABLE_TEXT_PAD_PT = 6
_STROKE_RGBA = (0, 0, 0, 255)
#: 三线表横线的线宽（booktabs 的 \midrule 约 0.5pt）。
_RULE_WIDTH_PT = 0.6

#: 一段文字：(内容, 字号, 基线抬升)；抬升为正是上标、为负是下标。
Run = tuple[str, float, float]
#: 一个文字块：从 (x, 基线 y) 起，若干段文字首尾相接地摆放。
TextBlock = tuple[float, float, Sequence[Run]]
#: 一条横线：(x0, x1, y)。
Rule = tuple[float, float, float]


def _add_text(pdfium_raw, doc_raw, page_raw, text: str, x: float, y: float, size: float = _FONT_SIZE_PT):
    obj = pdfium_raw.FPDFPageObj_NewTextObj(doc_raw, _FONT_NAME, size)
    # FPDF_WIDESTRING 是以 NUL 结尾的 UTF-16LE；缓冲区必须活到 SetText 返回。
    buffer = ctypes.create_string_buffer((text + "\x00").encode("utf-16-le"))
    pdfium_raw.FPDFText_SetText(obj, ctypes.cast(buffer, ctypes.POINTER(pdfium_raw.FPDF_WCHAR)))
    pdfium_raw.FPDFPageObj_Transform(obj, 1, 0, 0, 1, x, y)
    pdfium_raw.FPDFPage_InsertObject(page_raw, obj)
    return obj


def _right_edge(pdfium_raw, obj) -> float:
    left, bottom, right, top = (ctypes.c_float() for _ in range(4))
    pdfium_raw.FPDFPageObj_GetBounds(obj, left, bottom, right, top)
    return right.value


def _add_rule(pdfium_raw, page_raw, x0: float, x1: float, y: float) -> None:
    obj = pdfium_raw.FPDFPageObj_CreateNewPath(x0, y)
    pdfium_raw.FPDFPath_LineTo(obj, x1, y)
    pdfium_raw.FPDFPageObj_SetStrokeWidth(obj, _RULE_WIDTH_PT)
    pdfium_raw.FPDFPageObj_SetStrokeColor(obj, *_STROKE_RGBA)
    pdfium_raw.FPDFPath_SetDrawMode(obj, pdfium_raw.FPDF_FILLMODE_NONE, True)
    pdfium_raw.FPDFPage_InsertObject(page_raw, obj)


def _add_rect(pdfium_raw, page_raw, x: float, y: float, width: float, height: float) -> None:
    obj = pdfium_raw.FPDFPageObj_CreateNewRect(x, y, width, height)
    pdfium_raw.FPDFPageObj_SetStrokeColor(obj, *_STROKE_RGBA)
    pdfium_raw.FPDFPath_SetDrawMode(obj, pdfium_raw.FPDF_FILLMODE_NONE, True)
    pdfium_raw.FPDFPage_InsertObject(page_raw, obj)


def _save(pdf) -> bytes:
    buffer = io.BytesIO()
    pdf.save(buffer)
    pdf.close()
    return buffer.getvalue()


def make_text_pdf(pages: Sequence[Sequence[str]]) -> bytes:
    """每个元素是一页，页内每个字符串占一行。"""
    import pypdfium2 as pdfium
    import pypdfium2.raw as pdfium_raw

    pdf = pdfium.PdfDocument.new()
    for lines in pages:
        page = pdf.new_page(PAGE_WIDTH_PT, PAGE_HEIGHT_PT)
        for row, line in enumerate(lines):
            y = PAGE_HEIGHT_PT - _MARGIN_PT - row * _LINE_HEIGHT_PT
            _add_text(pdfium_raw, pdf.raw, page.raw, line, _MARGIN_PT, y)
        page.gen_content()
        page.close()
    return _save(pdf)


def make_image_only_pdf(page_count: int = 1) -> bytes:
    """每页只有一张位图、没有任何文字对象——扫描件的最小模型。"""
    import pypdfium2 as pdfium
    from PIL import Image

    pdf = pdfium.PdfDocument.new()
    for _ in range(page_count):
        page = pdf.new_page(PAGE_WIDTH_PT, PAGE_HEIGHT_PT)
        image = pdfium.PdfImage.new(pdf)
        bitmap = pdfium.PdfBitmap.from_pil(Image.new("RGB", _SCAN_IMAGE_PX, _SCAN_IMAGE_FILL))
        image.set_bitmap(bitmap)
        bitmap.close()
        width, height = _SCAN_IMAGE_PT
        image.set_matrix(pdfium.PdfMatrix().scale(width, height).translate(_MARGIN_PT, _MARGIN_PT))
        page.insert_obj(image)
        page.gen_content()
        page.close()
    return _save(pdf)


def make_layout_pdf(blocks: Sequence[TextBlock], rules: Sequence[Rule] = (), page_count: int = 1) -> bytes:
    """按坐标摆放的版面，每页相同。同一块里的段首尾相接（上下标紧贴前一个字符），块按给出的顺序写入，
    pdfium 的阅读顺序就是这个顺序。"""
    import pypdfium2 as pdfium
    import pypdfium2.raw as pdfium_raw

    pdf = pdfium.PdfDocument.new()
    for _ in range(page_count):
        page = pdf.new_page(PAGE_WIDTH_PT, PAGE_HEIGHT_PT)
        for x, y, runs in blocks:
            for text, size, rise in runs:
                obj = _add_text(pdfium_raw, pdf.raw, page.raw, text, x, y + rise, size)
                x = _right_edge(pdfium_raw, obj)
        for x0, x1, y in rules:
            _add_rule(pdfium_raw, page.raw, x0, x1, y)
        page.gen_content()
        page.close()
    return _save(pdf)


def make_table_pdf(rows: Sequence[Sequence[str]]) -> bytes:
    """单页、带完整框线的表格；pdfplumber 按框线识别单元格。"""
    import pypdfium2 as pdfium
    import pypdfium2.raw as pdfium_raw

    pdf = pdfium.PdfDocument.new()
    page = pdf.new_page(PAGE_WIDTH_PT, PAGE_HEIGHT_PT)
    top = PAGE_HEIGHT_PT - _MARGIN_PT
    for r, row in enumerate(rows):
        y = top - (r + 1) * _TABLE_CELL_HEIGHT_PT
        for c, value in enumerate(row):
            x = _MARGIN_PT + c * _TABLE_CELL_WIDTH_PT
            _add_rect(pdfium_raw, page.raw, x, y, _TABLE_CELL_WIDTH_PT, _TABLE_CELL_HEIGHT_PT)
            if value:
                _add_text(pdfium_raw, pdf.raw, page.raw, value, x + _TABLE_TEXT_PAD_PT, y + _TABLE_TEXT_PAD_PT)
    page.gen_content()
    page.close()
    return _save(pdf)
