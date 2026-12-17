"""样例 y（第 2 阶段 C1 批）：单元格段落排版与表格版式规则，每份只变一个因子，4 组字体字号（宋体 / 仿宋 × 10.5 / 16pt）。

- y1–y4 单元格左右边距：默认表格样式（TableNormal）的 tblCellMar、表格直接 tblCellMar、单元格 tcMar、
  无 tblStyle、样式表里没有表格样式。窄格里放一段汉字，看每行放几个字（内宽 = 格宽 − 左右边距）。
- y5 放不下的长西文词：自动调整（无 tblLayout）与固定列宽（tblLayout fixed）。
- y6–y8 单元格行距与文档网格：有 / 无 adjustLineHeightInTable、无网格对照；单倍 / 1.5 倍 / 固定 / 最小值。
- y9 边框粗细与行距：固定行距单行格，0.5 / 1.5 / 3pt 边框，看行与行的基线间距。
- y10 单元格段前段后；y11 行高 exact / atLeast 与 vAlign；y12 单元格里的缩进；y13 纵向合并。

y15–y17 在 samples_flow_c1.py，y18–y20 在 samples_shrink_c1.py。
"""

from ooxml_body import p, r
from ooxml_package import sect, settings_xml, styles_xml
from sample_base import ideographs

FONTS = [("宋体", 21), ("仿宋", 32), ("宋体", 32), ("仿宋", 21)]
TN_MAR = '<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar>'
ADJUST_LH = "<w:adjustLineHeightInTable/>"
LOOK = '<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>'


def run(text: str, font: str, sz: int) -> str:
    return r(text, eastAsia=font, latin=font, sz=sz)


def para(text: str, font: str, sz: int, **k) -> str:
    k.setdefault("jc", "left")
    return p([run(text, font, sz)], firstLine=k.pop("firstLine", 0), left=k.pop("left", 0), **k)


def margins(tag: str, sides: dict[str, int]) -> str:
    return f"<w:{tag}>" + "".join(f'<w:{s} w:w="{v}" w:type="dxa"/>' for s, v in sides.items()) + f"</w:{tag}>"


def tc(content: str, width: int, tc_mar: dict | None = None, valign: str | None = None, vmerge: str | None = None) -> str:
    pr = f'<w:tcW w:w="{width}" w:type="dxa"/>'
    if vmerge:
        pr += '<w:vMerge w:val="restart"/>' if vmerge == "restart" else "<w:vMerge/>"
    if tc_mar:
        pr += margins("tcMar", tc_mar)
    if valign:
        pr += f'<w:vAlign w:val="{valign}"/>'
    return f"<w:tc><w:tcPr>{pr}</w:tcPr>{content or p('')}</w:tc>"


def tr(cells: list[str], height: int | None = None, rule: str = "atLeast") -> str:
    pr = f'<w:trPr><w:trHeight w:val="{height}" w:hRule="{rule}"/></w:trPr>' if height else ""
    return f"<w:tr>{pr}{''.join(cells)}</w:tr>"


def tbl(rows: list[str], widths: list[int], style: str | None = "TableGrid", layout: str | None = None,
        cell_mar: dict | None = None, border_sz: int | None = None) -> str:
    pr = f'<w:tblStyle w:val="{style}"/>' if style else ""
    pr += '<w:tblW w:w="0" w:type="auto"/>'
    if border_sz:
        pr += "<w:tblBorders>" + "".join(
            f'<w:{s} w:val="single" w:sz="{border_sz}" w:space="0" w:color="auto"/>'
            for s in ("top", "left", "bottom", "right", "insideH", "insideV")) + "</w:tblBorders>"
    if layout:
        pr += f'<w:tblLayout w:type="{layout}"/>'
    if cell_mar is not None:
        pr += margins("tblCellMar", cell_mar)
    grid = "".join(f'<w:gridCol w:w="{w}"/>' for w in widths)
    return f"<w:tbl><w:tblPr>{pr}{LOOK}</w:tblPr><w:tblGrid>{grid}</w:tblGrid>{''.join(rows)}</w:tbl>"


def caption(text: str) -> str:
    return p([r(text)], jc="left", firstLine=0, left=0)


def doc(parts: list[str], styles: str | None = None, settings: str | None = None, grid: str | None = "lines") -> dict:
    return {"body": "".join(parts) + p(""), "final_sect": sect(grid=grid), "styles": styles or styles_xml(),
            "settings": settings or settings_xml()}


# ---- y1–y4 边距 ----
MAR_WIDTHS = [2000, 2600]


def mar_row(font: str, sz: int, tc_mar: dict | None = None) -> str:
    return tr([tc(para(ideographs(30), font, sz), MAR_WIDTHS[0], tc_mar), tc(para(ideographs(30), font, sz), MAR_WIDTHS[1])])


MAR_TABLES = {
    "nostyle": lambda f, s: tbl([mar_row(f, s)], MAR_WIDTHS, style=None),
    "grid": lambda f, s: tbl([mar_row(f, s)], MAR_WIDTHS),
    "direct0": lambda f, s: tbl([mar_row(f, s)], MAR_WIDTHS, style=None, cell_mar={"left": 0, "right": 0}),
    "direct300": lambda f, s: tbl([mar_row(f, s)], MAR_WIDTHS, cell_mar={"left": 300, "right": 300}),
    "tcmar400": lambda f, s: tbl([mar_row(f, s, {"left": 400, "right": 0})], MAR_WIDTHS),
    "badstyle": lambda f, s: tbl([mar_row(f, s)], MAR_WIDTHS, style="NoSuchTableStyle"),
    # 只写上下、不写左右：左右是继承还是归 0
    "partial": lambda f, s: tbl([mar_row(f, s)], MAR_WIDTHS, cell_mar={"top": 0, "bottom": 0}),
}


def margin_doc(tn_left_right: int | None, kinds: tuple[str, ...]):
    def build():
        styles = styles_xml()
        if tn_left_right is None:
            start = styles.index('<w:style w:type="table"')
            styles = styles[:start] + "</w:styles>"
        else:
            styles = styles.replace(TN_MAR, margins("tblCellMar", {"top": 0, "left": tn_left_right, "bottom": 0, "right": tn_left_right}))
        parts = []
        for font, sz in FONTS:
            for kind in kinds:
                parts += [caption(f"{kind} {font}{sz}"), MAR_TABLES[kind](font, sz)]
        return doc(parts, styles=styles)
    return build


# ---- y5 长西文词 ----
def wideword_doc():
    parts = []
    for i, (font, sz) in enumerate(FONTS):
        for layout in (None, "fixed"):
            year = 2020 + i * 2 + (layout == "fixed")
            row = tr([tc(para(f"{year}.01~{year}.05", font, sz), 1200), tc(para(ideographs(6), font, sz), 1200),
                      tc(para(ideographs(20), font, sz), 3000)])
            row2 = tr([tc(para(f"截至{year}.02~{year}.09期间", font, sz), 1200), tc(para(ideographs(7), font, sz), 1200),
                       tc(para(ideographs(21), font, sz), 3000)])
            parts += [caption(f"{layout or 'autofit'} {font}{sz}"), tbl([row, row2], [1200, 1200, 3000], layout=layout)]
    return doc(parts)


# ---- y6–y8 行距与网格 ----
SPACINGS = {"single": {}, "auto360": {"line": 360, "lineRule": "auto"}, "exact400": {"line": 400, "lineRule": "exact"},
            "least200": {"line": 200, "lineRule": "atLeast"}}


def line_doc(adjust: bool, grid: str | None):
    def build():
        parts = []
        for font, sz in FONTS:
            rows = [tr([tc(para(ideographs(30), font, sz, **sp), 2600), tc(para(ideographs(3), font, sz, **sp), 1500)])
                    for sp in SPACINGS.values()]
            parts += [caption(f"{font}{sz}"), tbl(rows, [2600, 1500])]
            parts += [para(ideographs(60), font, sz, **sp) for sp in SPACINGS.values()]
        settings = settings_xml() if adjust else settings_xml().replace(ADJUST_LH, "")
        return doc(parts, settings=settings, grid=grid)
    return build


# ---- y9 边框与行距 ----
def border_doc():
    parts = []
    for font, sz in FONTS:
        for bsz in (4, 12, 24):
            for name, sp in (("exact320", {"line": 320, "lineRule": "exact"}), ("single", {})):
                rows = [tr([tc(para(ideographs(4), font, sz, **sp), 2000), tc(para(ideographs(5), font, sz, **sp), 2000)]) for _ in range(4)]
                parts += [caption(f"b{bsz} {name} {font}{sz}"), tbl(rows, [2000, 2000], border_sz=bsz)]
    return doc(parts)


# ---- y10 段前段后 ----
def spacing_doc():
    parts = []
    for font, sz in FONTS:
        rows = []
        for before, after in ((0, 0), (200, 0), (0, 200), (200, 200)):
            plain = "".join(para(ideographs(4), font, sz) for _ in range(3))
            spaced = "".join(para(ideographs(4), font, sz, before=before, after=after) for _ in range(3))
            rows.append(tr([tc(plain, 2000), tc(spaced, 2000)]))
        parts += [caption(f"{font}{sz}"), tbl(rows, [2000, 2000])]
    return doc(parts)


# ---- y11 行高与垂直对齐 ----
def height_doc():
    parts = []
    for font, sz in FONTS:
        rows = []
        for height, rule in ((900, "exact"), (900, "atLeast"), (400, "exact"), (200, "atLeast")):
            cells = [tc(para(ideographs(2), font, sz), 1500, valign=v) for v in ("top", "center", "bottom")]
            cells.append(tc(para(ideographs(14), font, sz), 1500))
            rows.append(tr(cells, height, rule))
        rows.append(tr([tc(para(ideographs(3), font, sz), 1500) for _ in range(4)]))
        parts += [caption(f"{font}{sz}"), tbl(rows, [1500] * 4)]
    return doc(parts)


# ---- y12 缩进 ----
INDENTS = {"left420": {"left": 420}, "right420": {"right": 420}, "first2ch": {"firstLineChars": 200, "firstLine": 0},
           "hang2ch": {"hangingChars": 200, "hanging": 420, "leftChars": 200, "left": 420}}


def indent_doc():
    parts = []
    for font, sz in FONTS:
        rows = [tr([tc(para(ideographs(30), font, sz, **{"firstLine": None, "left": None, **ind}), 2600)]) for ind in INDENTS.values()]
        parts += [caption(f"{font}{sz}"), tbl(rows, [2600])]
    return doc(parts)


# ---- y13 纵向合并 ----
def vmerge_doc():
    parts = []
    for font, sz in FONTS:
        rows = [tr([tc(para(ideographs(40), font, sz), 1500, vmerge="restart"), tc(para(ideographs(4), font, sz), 2000)])]
        rows += [tr([tc("", 1500, vmerge="continue"), tc(para(ideographs(4), font, sz), 2000)]) for _ in range(2)]
        rows.append(tr([tc(para(ideographs(3), font, sz), 1500), tc(para(ideographs(3), font, sz), 2000)]))
        parts += [caption(f"{font}{sz}"), tbl(rows, [1500, 2000])]
    return doc(parts)


# ---- y14 行尾全角空格 ----
def ideo_space_doc():
    parts = []
    for font, sz in FONTS:
        n = int((2000 - 216) / 20 // (sz / 2))  # 内宽 89.2pt 一行正好放下的字数
        cases = {
            "end1": lambda n=n: ideographs(n) + "\u3000",
            "end2": lambda n=n: ideographs(n) + "\u3000\u3000",
            "mid1": lambda n=n: ideographs(n) + "\u3000" + ideographs(3),
            "mid2": lambda n=n: ideographs(n - 1) + "\u3000\u3000" + ideographs(3),
            "ascii": lambda n=n: ideographs(n) + " " + ideographs(3),
        }
        rows = [tr([tc(para(make(), font, sz), 2000), tc(para(make(), font, sz, jc="center"), 2000)])
                for make in cases.values()]
        parts += [caption(f"{' '.join(cases)} {font}{sz}"), tbl(rows, [2000, 2000], layout="fixed")]
    return doc(parts)


SAMPLES = {
    "y1_cellmar_tn108": ("单元格边距：TableNormal 108，无样式 / TableGrid / 直接 0 / 直接 300 / tcMar 400 / 不存在的样式",
                         margin_doc(108, ("nostyle", "grid", "direct0", "direct300", "tcmar400", "badstyle", "partial"))),
    "y2_cellmar_tn0": ("单元格边距：TableNormal 0，无样式 / TableGrid / 直接 300", margin_doc(0, ("nostyle", "grid", "direct300"))),
    "y3_cellmar_tn300": ("单元格边距：TableNormal 300，无样式 / TableGrid / 直接 0", margin_doc(300, ("nostyle", "grid", "direct0"))),
    "y4_cellmar_nostyles": ("单元格边距：样式表里没有表格样式，无样式 / 不存在的样式", margin_doc(None, ("nostyle", "badstyle"))),
    "y5_wideword": ("放不下的长西文词：自动调整 / 固定列宽", wideword_doc),
    "y6_cell_lh_adjust": ("单元格行距：网格 + adjustLineHeightInTable", line_doc(True, "lines")),
    "y7_cell_lh_noadjust": ("单元格行距：网格、无 adjustLineHeightInTable", line_doc(False, "lines")),
    "y8_cell_lh_nogrid": ("单元格行距：无网格对照", line_doc(True, None)),
    "y9_cell_border_pitch": ("边框 0.5 / 1.5 / 3pt × 固定 16pt / 单倍行距的行间距", border_doc),
    "y10_cell_spacing": ("单元格段前段后（同行左格无段距对照）", spacing_doc),
    "y11_row_height_valign": ("行高 exact / atLeast × vAlign top / center / bottom", height_doc),
    "y12_cell_indent": ("单元格里的左 / 右 / 首行 / 悬挂缩进", indent_doc),
    "y13_cell_vmerge": ("纵向合并：首格 40 字跨 3 行", vmerge_doc),
    "y14_ideo_space_tail": ("行尾全角空格：一行放满后段末 / 段中 1–2 个 U+3000，半角空格对照；左对齐 / 居中", ideo_space_doc),
}
