"""样例 y45 / y46：没有字的段（只有段落标记，或只有空格）；y43_pbdr_e：立体线的线高。

y46：这种段的行高按哪个字体槽位算。每组 5 个同样的段，单倍行距、无网格，行距 ÷ 字号就是所用字体的单倍行高比例。
西文槽位 Times New Roman / Calibri / Cambria × 东亚槽位 宋体 / 微软雅黑 × 10.5 / 14pt × 写不写 w:hint="eastAsia"
× 空段 / 只有一个空格。五种字体的单倍行高比例各不相同，量到的比例落在哪个字体上一目了然。

y45：这种段「放不放得下本页」看哪条底边。每个用例占一页：页首一个固定行距的占位段（高 H），后面跟三个同样的空段。
H 让第 3 个空段「从行顶往下 f」的位置恰好落在页底，f 在自然行盒底、整行行盒底附近各按 0.5pt 一档扫，中间隔 2pt 取一个点。
第 3 段留在本页 ⇔ WPS 计入的底 ≤ f。y40 已经量过有字的行（看自然行盒底）；这里看没有字的段是否同一条规则。
三个槽位写同一个字体（宋体、微软雅黑 × 10.5 / 14pt），这样行高与槽位怎么选无关。
行距：1.5 倍（无网格）、单倍与 1.5 倍（行网格 15.6pt）。只有空格的段只做无网格的四个关键点。
扫的范围按本机字体文件估，结论以量到的行顶为准。

y43_pbdr_e：threeDEmboss / threeDEngrave 的下边框 × 16 档线宽（y43_pbdr_b / _c 的五档定不出式子）。

本模块排在 gen_samples.MODULES 最后（取字序列是全局的，排前面会改掉其他样例的正文）。
"""

from ooxml_body import p, r
from ooxml_package import sect, styles_xml
from samples_borders_c2a import bdr, borders_doc
from samples_pagefit_c1e import BODY_PT, FIT_FONTS, FIT_SIZES, SPACINGS, _content_height, _geometry

STEP_PT = 0.5
EMPTY_SPACINGS = {None: ("m15",), "lines": ("single", "m15")}
SLOT_LATIN = ("Times New Roman", "Calibri", "Cambria")
SLOT_EAST_ASIAN = ("宋体", "微软雅黑")
GROUP_SIZE = 5


def _scan(natural_bottom: float, pitch: float) -> list[float]:
    """自然行盒底、整行行盒底两侧各 ±1.5pt 按 0.5pt 一档，中间每 2pt 一个点。"""
    points = set()
    for center in (natural_bottom, pitch):
        for j in range(-3, 4):
            points.add(round(center + j * STEP_PT, 2))
    mid = natural_bottom + 2
    while mid < pitch - 1.5:
        points.add(round(mid, 2))
        mid += 2
    return sorted(points)


def _rpr(latin: str, east_asian: str, sz: int, hint: bool = False) -> str:
    hint_attr = ' w:hint="eastAsia"' if hint else ""
    fonts = f'<w:rFonts{hint_attr} w:ascii="{latin}" w:hAnsi="{latin}" w:eastAsia="{east_asian}"/>'
    return f'{fonts}<w:sz w:val="{sz}"/><w:szCs w:val="{sz}"/>'


def _blank(kind: str, mark: str, **props) -> str:
    """kind：empty 只有段落标记；space 一个空格（run 与段落标记同一套字符属性）。"""
    body = f'<w:r><w:rPr>{mark}</w:rPr><w:t xml:space="preserve"> </w:t></w:r>' if kind == "space" else ""
    return p([body] if body else "", jc="left", left=0, firstLine=0, mark=mark, **props)


def empty_fit_doc(grid: str | None):
    def build():
        parts, labels = [], []
        for font, path in FIT_FONTS:
            for sz in FIT_SIZES:
                glyph = _content_height(path, sz / 2)
                for spacing in EMPTY_SPACINGS[grid]:
                    pitch, _glyph_bottom, natural_bottom = _geometry(spacing, glyph, grid)
                    scans = [("empty", f) for f in _scan(natural_bottom, pitch)]
                    if not grid:
                        scans += [("space", round(c + d, 2)) for c in (natural_bottom, pitch) for d in (-STEP_PT, STEP_PT)]
                    for kind, f in scans:
                        spacer = round((BODY_PT - 2 * pitch - f) * 20)
                        tag = f"{kind} {spacing} {font}{sz} f={f:.2f}"
                        parts.append(p([r(tag)], jc="left", left=0, firstLine=0, pageBreakBefore=bool(parts),
                                       line=spacer, lineRule="exact"))
                        labels.append({"role": "spacer", "spacerPt": spacer / 20})
                        for n in range(3):
                            parts.append(_blank(kind, _rpr(font, font, sz), **SPACINGS[spacing]))
                            labels.append({"role": "blank", "n": n, "kind": kind, "spacing": spacing, "font": font,
                                           "sz": sz, "f": f, "pitch": round(pitch, 2),
                                           "naturalBottom": round(natural_bottom, 2), "grid": grid})
        return {"body": "".join(parts), "final_sect": sect(grid=grid), "styles": styles_xml(sz=21), "labels": labels}

    return build


def blank_font_doc():
    parts, labels = [], []
    for latin in SLOT_LATIN:
        for east_asian in SLOT_EAST_ASIAN:
            for sz in FIT_SIZES:
                for hint in (False, True):
                    for kind in ("empty", "space"):
                        case = {"latin": latin, "eastAsian": east_asian, "sz": sz, "hint": hint, "kind": kind}
                        tag = f"{kind} {latin} / {east_asian} {sz} {'hint' if hint else 'nohint'}"
                        parts.append(p([r(tag)], jc="left", left=0, firstLine=0))
                        labels.append({"role": "label", **case})
                        for n in range(GROUP_SIZE):
                            parts.append(_blank(kind, _rpr(latin, east_asian, sz, hint)))
                            labels.append({"role": "blank", "n": n, **case})
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "labels": labels}


THREE_D_SIZES = (4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 28, 32, 48, 72, 96)
BORDER_CASES_E = [
    ("plain", [("", {})]),
    *[(f"bottom {val} {size}/1", [(bdr({"bottom": (size, 1, val)}), {})])
      for val in ("threeDEmboss", "threeDEngrave") for size in THREE_D_SIZES],
]

SAMPLES = {
    "y45_fit_empty_nogrid": ("空段 / 只有空格的段放不放得下本页（自然行盒底 / 整行行盒底）：无网格", empty_fit_doc(None)),
    "y45_fit_empty_lines": ("空段放不放得下本页（自然行盒底 / 整行行盒底）：行网格 15.6pt", empty_fit_doc("lines")),
    "y46_blank_font": ("空段 / 只有空格的段按哪个字体槽位算行高：西文 3 款 × 东亚 2 款 × 2 字号 × hint", blank_font_doc),
    "y43_pbdr_e": ("段落边框第五组：立体线（threeDEmboss / threeDEngrave）× 16 档线宽的线高", borders_doc(None, BORDER_CASES_E)),
}
