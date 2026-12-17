"""PDF → 每页 PNG + 逐字基线坐标 → 行。WPS 导出的 PDF 与我方 printToPDF 的 PDF 走同一套提取，口径一致。

行的判定：同一页内按字符基线 Y 聚类（容差 LINE_TOL_PT），同一基线上 X 有大跳变（分栏）时另起一行。
输出坐标单位为磅，Y 为相对页面顶边的基线位置。
"""

import pypdfium2 as pdfium

RENDER_SCALE = 96 / 72
LINE_TOL_PT = 1.2
COLUMN_GAP_PT = 40.0
SKIP_CHARS = {" ", "\u3000", "\t", "\r", "\n", "\u00a0", "\u200b", "\ufffe", "\uffff"}


def render_pngs(pdf_path: str, out_prefix: str, max_pages: int | None = None) -> list[str]:
    pdf = pdfium.PdfDocument(pdf_path)
    paths = []
    for i in range(min(len(pdf), max_pages or len(pdf))):
        image = pdf[i].render(scale=RENDER_SCALE).to_pil()
        path = f"{out_prefix}-p{i + 1}.png"
        image.save(path)
        paths.append(path)
    return paths


def _page_chars(page) -> list[dict]:
    height = page.get_height()
    textpage = page.get_textpage()
    chars = []
    for i in range(textpage.count_chars()):
        ch = textpage.get_text_range(i, 1)
        if not ch or ch in SKIP_CHARS or ord(ch[0]) < 32:
            continue
        box = textpage.get_charbox(i, loose=False)
        origin = _char_origin(textpage, i)
        if origin is None:
            origin = (box[0], box[1])
        chars.append({"ch": ch, "x": origin[0], "y": height - origin[1], "x2": box[2]})
    return chars


def _char_origin(textpage, index):
    import ctypes

    x, y = ctypes.c_double(), ctypes.c_double()
    ok = pdfium.raw.FPDFText_GetCharOrigin(textpage.raw, index, ctypes.byref(x), ctypes.byref(y))
    return (x.value, y.value) if ok else None


def _clusters(chars: list[dict]) -> list[list[dict]]:
    """按基线 Y 聚类（上下标的基线偏移在容差外，会单独成簇，随后并回最近的簇）。"""
    rows: list[list[dict]] = []
    for c in sorted(chars, key=lambda c: c["y"]):
        if rows and abs(c["y"] - rows[-1][0]["y"]) <= LINE_TOL_PT:
            rows[-1].append(c)
        else:
            rows.append([c])
    return rows


def _group_lines(chars: list[dict], page_width: float) -> list[dict]:
    lines: list[dict] = []
    for row in _clusters(chars):
        row.sort(key=lambda c: c["x"])
        base_y = max((c["y"] for c in row), key=lambda y: sum(1 for c in row if abs(c["y"] - y) < 0.3))
        segs = [[row[0]]]
        for c in row[1:]:
            if c["x"] - segs[-1][-1]["x2"] > COLUMN_GAP_PT:
                segs.append([c])
            else:
                segs[-1].append(c)
        split = len(segs) > 1
        for seg in segs:
            col = 1 if split and seg[0]["x"] >= page_width / 2 else 0
            lines.append({"y": base_y, "x": seg[0]["x"], "text": "".join(c["ch"] for c in seg), "col": col, "split": split})
    has_cols = any(ln["split"] and ln["col"] for ln in lines)
    if has_cols:
        for ln in lines:
            if not ln["split"]:
                ln["col"] = 1 if ln["x"] >= page_width / 2 else 0
    lines.sort(key=lambda ln: (ln["col"], ln["y"], ln["x"]))
    return lines


def pdf_lines(pdf_path: str, max_pages: int | None = None) -> dict:
    pdf = pdfium.PdfDocument(pdf_path)
    pages = []
    for i in range(min(len(pdf), max_pages or len(pdf))):
        page = pdf[i]
        lines = _group_lines(_page_chars(page), page.get_width())
        pages.append({
            "width": round(page.get_width(), 2),
            "height": round(page.get_height(), 2),
            "lines": [{"y": round(ln["y"], 2), "x": round(ln["x"], 2), "text": ln["text"]} for ln in lines],
        })
    return {"pageCount": len(pdf), "pages": pages}
