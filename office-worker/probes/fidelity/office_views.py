"""WPS/Word 视图导出：最终版、所有标记（应用默认）、原始版、行内修订；PDF 基线挂到 COM 行上。

行内视图只在导出期间临时改 View.MarkupMode，导出后立刻还原；其余视图切换在关闭文档前恢复为打开时的状态。
"""

from pathlib import Path

from com_lines import norm
from pdf_lines import render_pngs

WD_EXPORT_PDF = 17
MARKUP_INLINE = 1
VIEW_FINAL = 0
VIEW_ORIGINAL = 1
MATCH_LOOKAHEAD = 12
MATCH_PREFIX = 4
# PDF 行文本含编号 / 项目符号（COM 段落文本没有）：行首前缀允许出现在前 N 个字符内。
MAX_LABEL_CHARS = 8


def export(doc, pdf: Path, png_prefix: Path, max_pages: int | None = None) -> dict:
    doc.ExportAsFixedFormat(str(pdf), WD_EXPORT_PDF)
    return {"pdf": str(pdf), "pngs": render_pngs(str(pdf), str(png_prefix), max_pages)}


def attach_baselines(paragraphs: list[dict], texts: list[str], pdf: dict) -> int:
    """把 PDF 基线挂到 COM 行上：同页内按顺序、用行首几个字匹配。返回匹配上的行数。"""
    by_page: dict[int, list[tuple[dict, str]]] = {}
    for para, raw in zip(paragraphs, texts, strict=False):
        offsets = [line["normOffset"] for line in para["lines"]] + [len(raw)]
        for line, a, b in zip(para["lines"], offsets, offsets[1:], strict=False):
            by_page.setdefault(line["page"], []).append((line, raw[a:b]))
    matched = 0
    for page_no, items in by_page.items():
        if page_no - 1 >= len(pdf["pages"]):
            continue
        pdf_page = pdf["pages"][page_no - 1]["lines"]
        cursor = 0
        for line, text in items:
            if not text:
                continue
            prefix = text[:MATCH_PREFIX]
            for j in range(cursor, min(cursor + MATCH_LOOKAHEAD, len(pdf_page))):
                pos = norm(pdf_page[j]["text"]).find(prefix)
                if 0 <= pos <= (MAX_LABEL_CHARS if line["normOffset"] == 0 else 0):
                    line["baseline"] = pdf_page[j]["y"]
                    line["x"] = pdf_page[j]["x"]
                    cursor = j + 1
                    matched += 1
                    break
    return matched


def _set_view(view, show_markup: bool, revisions_view: int) -> None:
    view.ShowRevisionsAndComments = show_markup
    view.RevisionsView = revisions_view


def export_review_views(doc, out: Path, name: str) -> dict:
    """修订/批注样例：默认标记视图、原始版、行内修订三份 PDF；结束时切到最终版无标记（供逐行扫描）。"""
    view = doc.Windows(1).View
    views = {"markup": export(doc, out / f"{name}-markup.pdf", out / "png" / f"{name}-markup")}
    _set_view(view, False, VIEW_ORIGINAL)
    views["original"] = export(doc, out / f"{name}-original.pdf", out / "png" / f"{name}-original")
    _set_view(view, True, VIEW_FINAL)
    old_mode = view.MarkupMode
    try:
        view.MarkupMode = MARKUP_INLINE
        views["inline"] = export(doc, out / f"{name}-inline.pdf", out / "png" / f"{name}-inline")
    finally:
        view.MarkupMode = old_mode
    _set_view(view, False, VIEW_FINAL)
    return views
