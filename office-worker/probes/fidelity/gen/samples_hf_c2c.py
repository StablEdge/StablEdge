"""样例 y47：页眉 / 页脚比页边距高时，正文区从哪里开始、到哪里为止。

真实公文里页脚距边界常常接近甚至大于下边距（页码放在版心外沿），页脚的高度就会把正文区的底往上顶；
页眉同理把正文区的顶往下推。这里量：顶到哪、推到哪，与页眉 / 页脚里各段的字体、字号、段数、段距、边框、
行网格、图文框（framePr 里的页码）有什么关系；以及首页不同、奇偶页不同时各页用哪一套。

每份文档一种页眉 / 页脚，51 个用例各占一页：页首一个固定行距的占位段（高 H_k），后面两行固定 12pt 的正文。
H_k 让第二行的行底（按「正文区 = 页边距以内」算）落在下边距线上方 45pt 到下方 5pt，每 1pt 一档。
- 每页第一行的行顶 = 正文区的顶（页眉把它推下去多少直接读出）；
- 第二行留在本页的最大 k = 正文区的底（页脚把它顶上来多少，1pt 分辨率；plain 是对照）。
正文字号 9pt、固定行距，和行网格无关。页眉 / 页脚的三个字体槽位写同一个字体，行高与槽位怎么选无关
（empty 一份除外：只有段落标记，西文 Times New Roman、东亚宋体，看空段规则在页眉页脚里是否照旧）。

本模块排在 gen_samples.MODULES 最后（不取全局字序列，但排在后面不影响既有样例的顺序）。
"""

from ooxml_body import field, p, r
from ooxml_package import sect, settings_xml, styles_xml

PAGE_H = 16838
SIDE = 1800
PUSH_MARGIN = 1000  # 50pt：页眉距边界 851（42.55pt）、页脚距边界 992（49.6pt）加上任何一行字都会超出
SAFE_MARGIN = 1440  # 72pt：一行 9pt 的页眉 / 页脚放得下，不该挤占
LINE = 240
CASES = 51
BOTTOM_BORDER = '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="auto"/></w:pBdr>'
FRAME = '<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="center" w:y="1"/>'
BLANK_MARK = '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/><w:sz w:val="18"/><w:szCs w:val="18"/>'


def _para(text: str, font: str, sz: int, **props) -> str:
    """页眉 / 页脚里的一段：三个槽位同一个字体。"""
    return p([r(text, latin=font, eastAsia=font, sz=sz)], jc="center", left=0, firstLine=0, **props)


def _body(margin: int) -> tuple[str, list[dict]]:
    parts, labels = [], []
    base = PAGE_H - 2 * margin - 69 * 20  # 第二行行底在下边距线上方 45pt 时占位段的高
    for k in range(CASES):
        spacer = base + 20 * k
        parts.append(p([r(f"case {k:02d}", sz=18)], jc="left", left=0, firstLine=0, pageBreakBefore=bool(k),
                       line=spacer, lineRule="exact"))
        labels.append({"role": "spacer", "k": k, "spacerPt": spacer / 20, "offsetPt": k - 45})
        for n in range(2):
            parts.append(p([r(f"case {k:02d} line {n}", sz=18)], jc="left", left=0, firstLine=0, line=LINE, lineRule="exact"))
            labels.append({"role": "line", "k": k, "n": n, "offsetPt": k - 45})
    return "".join(parts), labels


def hf_doc(header: str | None, footer: str | None, margin: int = PUSH_MARGIN, grid: str | None = None,
           extra: dict[str, tuple[str, str]] | None = None, refs: str | None = None, title_pg: bool = False,
           settings_extra: str = "", negative: bool = False):
    """negative：上下页边距写成负数（OOXML：正文区固定，页眉页脚不挤占）。"""
    def build():
        body, labels = _body(margin)
        sign = -1 if negative else 1
        final = sect(top=sign * margin, bottom=sign * margin, left=SIDE, right=SIDE, grid=grid,
                     header=bool(header or footer), refs=refs, title_pg=title_pg)
        out = {"body": body, "final_sect": final, "styles": styles_xml(sz=21), "labels": labels,
               "header_xml": header, "footer_xml": footer}
        if extra:
            out["extra_parts"] = extra
        if settings_extra:
            out["settings"] = settings_xml(settings_extra)
        return out

    return build


def _same(font: str, sz: int, count: int = 1, **props):
    """页眉、页脚各 count 段同样的字。"""
    return ("".join(_para(f"header {i}", font, sz, **props) for i in range(count)),
            "".join(_para(f"footer {i}", font, sz, **props) for i in range(count)))


_ST9 = _same("宋体", 18)
_VARIANT_REFS = "".join(
    f'<w:{kind}Reference w:type="{typ}" r:id="rId{kind[0].upper()}{n}"/>'
    for kind in ("header", "footer") for n, typ in ((1, "default"), (2, "first"), (3, "even"))
)
_VARIANT_PARTS = {
    "rIdH2": ("header", _same("宋体", 28, 2)[0]),
    "rIdH3": ("header", _same("微软雅黑", 28)[0]),
    "rIdF2": ("footer", _same("宋体", 28, 2)[1]),
    "rIdF3": ("footer", _same("微软雅黑", 28)[1]),
}

_ODD_EVEN_REFS = "".join(
    f'<w:{kind}Reference w:type="{typ}" r:id="rId{kind[0].upper()}{n}"/>'
    for kind in ("header", "footer") for n, typ in ((1, "default"), (3, "even"))
)
RESTART_PAGES = 6


def restart_doc():
    """奇偶页不同 + 第二节页码从 1 重新编：第一节只有一页，第二节的第一页是第 2 张纸、页码 1。
    默认（奇数页）页眉一行宋体 9pt，偶数页一行微软雅黑 14pt：每页第一行的行顶说明用的是哪一套（按页码还是按第几张纸）。"""
    def page_sect(last: bool, page_fmt: str | None = None) -> str:
        return sect(top=PUSH_MARGIN, bottom=PUSH_MARGIN, left=SIDE, right=SIDE, grid=None, refs=_ODD_EVEN_REFS,
                    page_fmt=page_fmt, last=last)

    parts = [p([r("cover", sz=18)], jc="left", left=0, firstLine=0, line=LINE, lineRule="exact", sect=page_sect(False))]
    labels = [{"role": "cover"}]
    for n in range(RESTART_PAGES):
        parts.append(p([r(f"page {n}", sz=18)], jc="left", left=0, firstLine=0, pageBreakBefore=bool(n),
                       line=LINE, lineRule="exact"))
        labels.append({"role": "page", "n": n})
    return {"body": "".join(parts), "final_sect": page_sect(True, 'w:start="1"'), "styles": styles_xml(sz=21),
            "labels": labels, "header_xml": _ST9[0], "footer_xml": _ST9[1],
            "extra_parts": {k: v for k, v in _VARIANT_PARTS.items() if k.endswith("3")},
            "settings": settings_xml("<w:evenAndOddHeaders/>")}


SAMPLES = {
    "y47_hf_plain": ("页眉页脚对照：没有页眉页脚，页边距 50pt", hf_doc(None, None)),
    "y47_hf_nopush": ("页眉页脚各一行宋体 9pt，页边距 72pt（放得下，不该挤占）", hf_doc(*_ST9, margin=SAFE_MARGIN)),
    "y47_hf_st9": ("页眉页脚各一行宋体 9pt，页边距 50pt", hf_doc(*_ST9)),
    "y47_hf_st14": ("页眉页脚各一行宋体 14pt，页边距 50pt", hf_doc(*_same("宋体", 28))),
    "y47_hf_yh9": ("页眉页脚各一行微软雅黑 9pt，页边距 50pt", hf_doc(*_same("微软雅黑", 18))),
    "y47_hf_yh14": ("页眉页脚各一行微软雅黑 14pt，页边距 50pt", hf_doc(*_same("微软雅黑", 28))),
    "y47_hf_two": ("页眉页脚各两段宋体 9pt，页边距 50pt", hf_doc(*_same("宋体", 18, 2))),
    "y47_hf_space": ("页眉页脚各一行宋体 9pt，段前段后各 6pt", hf_doc(*_same("宋体", 18, before=120, after=120))),
    "y47_hf_border_frame": (
        "页眉一行宋体 9pt 带下边框；页脚 = 图文框里的 14pt 页码 + 一个 9pt 空段",
        hf_doc(_para("header 0", "宋体", 18, raw_border=BOTTOM_BORDER),
               p([field("PAGE", latin="宋体", eastAsia="宋体", sz=28)], jc="center", raw_frame=FRAME)
               + p("", jc="center", mark=BLANK_MARK)),
    ),
    "y47_hf_grid": ("页眉页脚各一行宋体 9pt，行网格 15.6pt", hf_doc(*_ST9, grid="lines")),
    "y47_hf_grid_nosnap": ("页眉页脚各一行宋体 9pt、不对齐网格，行网格 15.6pt", hf_doc(*_same("宋体", 18, snap=False), grid="lines")),
    "y47_hf_empty": ("页眉页脚各一个空段（西文 Times New Roman、东亚宋体 9pt）",
                     hf_doc(p("", mark=BLANK_MARK), p("", mark=BLANK_MARK))),
    "y47_hf_variants": (
        "首页不同 + 奇偶页不同：默认一行宋体 9pt，首页两行宋体 14pt，偶数页一行微软雅黑 14pt",
        hf_doc(*_ST9, extra=_VARIANT_PARTS, refs=_VARIANT_REFS, title_pg=True, settings_extra="<w:evenAndOddHeaders/>"),
    ),
    "y47_hf_negative": ("页眉页脚各一行宋体 14pt，上下页边距写成 −50pt（负数 = 正文区固定）",
                        hf_doc(*_same("宋体", 28), negative=True)),
    "y47_hf_restart": ("奇偶页不同 + 第二节页码重新从 1 编：奇偶按页码还是按第几张纸", restart_doc),
}
