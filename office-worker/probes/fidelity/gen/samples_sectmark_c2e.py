"""样例 y49：分节符所在的空段占不占高度；连续分节（w:type=continuous）接在同一页的哪里。

真实公文里常见「只有一个分节符空段」的节，和页面设置相同的连续分节。这里量：
- cont：正文 + 分节符空段，下一节连续 —— 下一节的第一段紧跟在哪里（空段占不占一行）；
- only_next：一节只有分节符空段、另起一页，再下一节连续 —— 这一页上空段占不占高度、要不要单独一页；
- only_cont：一节只有分节符空段、连续，再下一节连续 —— 三节是否排在同一页；
- fit_next / fit_cont：正文排到离页底 d pt 处再接分节符空段（d 小于空段行高时空段放不下）——
  下一节另起一页时会不会多出一页；下一节连续时它的第一段排在下一页的页首还是空段下面；
- cont_grid：同 cont，行网格 15.6pt（空段是否照常对齐网格）；
- cont_fn：同 cont，第 0、2 组的正文带一个脚注 —— 有脚注的节后面的连续分节还接不接在同一页；
- cont_fn_text：同 cont_fn，但分节符写在有字的段落上（没有分节符空段）。

分节符空段的段落标记：2 字体 × 2 字号（三个槽位同一个字体）。正文一律 9pt、固定行距 12pt，位置直接可读。
各节页面设置完全相同（页边距 50pt、无页眉页脚）。正文用模块内固定的字，不取全局字序列。
"""

from ooxml_body import p, r
from ooxml_package import FOOTNOTE_FIRST_ID, sect, styles_xml

PAGE_H = 16838
MARGIN = 1000
LINE = 240
FONTS = ("宋体", "微软雅黑")
SIZES = (21, 28)
COMBOS = [(font, sz) for font in FONTS for sz in SIZES]
GAPS = (0, 5, 10, 30)  # 正文末行行底到正文区底的距离（pt）


def _sect(grid, break_type=None) -> str:
    return sect(top=MARGIN, bottom=MARGIN, grid=grid, break_type=break_type)


def _mark(font: str, sz: int) -> str:
    return f'<w:rFonts w:ascii="{font}" w:hAnsi="{font}" w:eastAsia="{font}"/><w:sz w:val="{sz}"/><w:szCs w:val="{sz}"/>'


def _line(text: str, **props) -> str:
    return p([r(text, sz=18)], jc="left", left=0, firstLine=0, line=LINE, lineRule="exact", **props)


def _empty(font: str, sz: int, sect_xml: str) -> str:
    return p("", jc="left", left=0, firstLine=0, mark=_mark(font, sz), sect=sect_xml)


def _doc(parts, labels, grid, final_type):
    return {"body": "".join(parts), "final_sect": _sect(grid, final_type), "styles": styles_xml(sz=21), "labels": labels}


def cont_doc(grid):
    """每组：一行正文 + 分节符空段；下一组所在的节连续。"""
    def build():
        parts, labels = [], []
        for k, (font, sz) in enumerate(COMBOS):
            parts.append(_line(f"cont a {k}"))
            labels.append({"role": "a", "k": k, "font": font, "sz": sz})
            parts.append(_empty(font, sz, _sect(grid, "continuous" if k else None)))
            labels.append({"role": "mark", "k": k, "font": font, "sz": sz})
        parts.append(_line("cont z"))
        labels.append({"role": "z"})
        return _doc(parts, labels, grid, "continuous")

    return build


def footnote_doc(text_mark: bool):
    """同 cont；第 0、2 组的正文带一个脚注。text_mark：分节符写在正文段落上，不另设空段。"""
    def build():
        parts, labels, notes = [], [], []
        for k, (font, sz) in enumerate(COMBOS):
            runs = [r(f"fn a {k}", sz=18)]
            if k % 2 == 0:
                runs.append(f'<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr>'
                            f'<w:footnoteReference w:id="{FOOTNOTE_FIRST_ID + len(notes)}"/></w:r>')
                notes.append(p([r(f"note {k}", sz=18)], jc="left", left=0, firstLine=0))
            sect_xml = _sect(None, "continuous" if k else None)
            props = {"sect": sect_xml} if text_mark else {}
            parts.append(p(runs, jc="left", left=0, firstLine=0, line=LINE, lineRule="exact", **props))
            labels.append({"role": "a", "k": k, "note": k % 2 == 0})
            if not text_mark:
                parts.append(_empty(font, sz, sect_xml))
                labels.append({"role": "mark", "k": k, "font": font, "sz": sz})
        parts.append(_line("fn z"))
        labels.append({"role": "z"})
        return {**_doc(parts, labels, None, "continuous"), "footnotes": notes}

    return build


def only_doc(mark_type: str):
    """每组三节：{一行正文（带分节符）}，{分节符空段}（mark_type），{一行正文（带分节符）}（连续）。组与组之间另起一页。"""
    def build():
        parts, labels = [], []
        for k, (font, sz) in enumerate(COMBOS):
            parts.append(_line(f"only a {k}", sect=_sect(None, "nextPage" if k else None)))
            labels.append({"role": "a", "k": k, "font": font, "sz": sz})
            parts.append(_empty(font, sz, _sect(None, mark_type)))
            labels.append({"role": "mark", "k": k, "font": font, "sz": sz})
            parts.append(_line(f"only b {k}", sect=_sect(None, "continuous")))
            labels.append({"role": "b", "k": k, "font": font, "sz": sz})
        parts.append(_line("only z"))
        labels.append({"role": "z"})
        return _doc(parts, labels, None, "nextPage")

    return build


def fit_doc(next_type: str):
    """每组：占位段 + 一行正文（行底离正文区底 d pt）+ 分节符空段；下一节（next_type）第一段是 b，再另起一页排下一组。"""
    def build():
        parts, labels = [], []
        body_h = PAGE_H - 2 * MARGIN
        cases = [(font, sz, gap) for font, sz in COMBOS for gap in GAPS]
        for k, (font, sz, gap) in enumerate(cases):
            tag = {"k": k, "font": font, "sz": sz, "gapPt": gap}
            if k:
                # 上一组的 b：本节（上一组分节符之后的那一节）的第一段。
                parts.append(_line(f"fit b {k - 1}"))
                labels.append({"role": "b", **{**tag, "k": k - 1, "font": cases[k - 1][0], "sz": cases[k - 1][1],
                                               "gapPt": cases[k - 1][2]}})
            parts.append(p([r(f"fit s {k}", sz=18)], jc="left", left=0, firstLine=0, pageBreakBefore=bool(k),
                           line=body_h - LINE - 20 * gap, lineRule="exact"))
            labels.append({"role": "spacer", **tag})
            parts.append(_line(f"fit a {k}"))
            labels.append({"role": "a", **tag})
            parts.append(_empty(font, sz, _sect(None, next_type if k else None)))
            labels.append({"role": "mark", **tag})
        last = cases[-1]
        parts.append(_line(f"fit b {len(cases) - 1}"))
        labels.append({"role": "b", "k": len(cases) - 1, "font": last[0], "sz": last[1], "gapPt": last[2]})
        return _doc(parts, labels, None, next_type)

    return build


SAMPLES = {
    "y49_sm_cont": ("分节符空段后接连续分节：空段占不占一行", cont_doc(None)),
    "y49_sm_cont_grid": ("分节符空段后接连续分节，行网格 15.6pt", cont_doc("lines")),
    "y49_sm_cont_fn": ("有脚注的节后接连续分节（分节符空段）", footnote_doc(False)),
    "y49_sm_cont_fn_text": ("有脚注的节后接连续分节（分节符写在有字的段落上）", footnote_doc(True)),
    "y49_sm_only_next": ("一节只有分节符空段、另起一页，下一节连续", only_doc("nextPage")),
    "y49_sm_only_cont": ("一节只有分节符空段、连续，下一节连续", only_doc("continuous")),
    "y49_sm_fit_next": ("正文排到页底附近再接分节符空段，下一节另起一页：会不会多一页", fit_doc("nextPage")),
    "y49_sm_fit_cont": ("正文排到页底附近再接分节符空段，下一节连续：第一段排在哪", fit_doc("continuous")),
}
