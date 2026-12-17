"""样例 x：表格分页类——浮动表格（tblpPr）+ 超高首行、行跨页拆分、cantSplit / tblHeader、嵌套表格。

浮动表的变量只有两个：tblpY（页内锚点纵坐标）与首行单元格里的空段数；同一组参数另出一份非浮动对照，
把「浮动」与「行超高拆分」两个效应分开。
"""

from corpus import cn
from ooxml_body import cell, p, r, row, table
from ooxml_package import sect

WIDTHS = [1500, 3000, 3800]
INDENT = {"firstLineChars": 200, "firstLine": 420}
FLOAT_PR = '<w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="page" w:horzAnchor="margin" w:tblpY="{y}"/>'
LEAD_PARAS = 6
TAIL_PARAS = 8
BODY_ROWS = 5


def floating(xml: str, y: int | None) -> str:
    if y is None:
        return xml
    return xml.replace('<w:tblStyle w:val="TableGrid"/>', '<w:tblStyle w:val="TableGrid"/>' + FLOAT_PR.format(y=y), 1)


def tall_first_row(empty: int) -> str:
    paras = "".join(p("") for _ in range(empty)) + p([r("附件　项目情况汇总", b=True)], jc="center")
    return row([cell(paras, sum(WIDTHS), span=len(WIDTHS))])


def body_rows(n: int) -> list[str]:
    return [row([cell(str(i + 1), WIDTHS[0]), cell(cn(i)[:16], WIDTHS[1]), cell(cn(i + 1)[:28], WIDTHS[2])]) for i in range(n)]


def float_tall(y: int | None, empty: int, lead_paras: int = LEAD_PARAS):
    def build():
        tbl = floating(table([tall_first_row(empty), *body_rows(BODY_ROWS)], WIDTHS), y)
        lead = "".join(p(cn(i), **INDENT) for i in range(lead_paras))
        tail = "".join(p(cn(i + 2), **INDENT) for i in range(TAIL_PARAS))
        return {"body": lead + tbl + tail, "final_sect": sect(grid="lines")}
    return build


def multi_para_row(paras: int, cant_split: bool) -> str:
    content = "".join(p(cn(i)[:40]) for i in range(paras))
    xml = row([cell(str(paras), WIDTHS[0]), cell(content, WIDTHS[1] + WIDTHS[2], span=2)])
    return xml.replace("<w:tr>", "<w:tr><w:trPr><w:cantSplit/></w:trPr>", 1) if cant_split else xml


def header_cantsplit():
    head = row([cell(t, w, shade="D9E2F3") for t, w in zip(["序号", "事项", "说明"], WIDTHS, strict=True)], header=True)
    rows = [head]
    for i in range(12):
        rows.append(multi_para_row(3 + i % 4 * 2, cant_split=i % 2 == 0))
    body = p([r("表1　跨页表格：标题行重复与行不跨页", b=True)], jc="center") + table(rows, WIDTHS)
    return {"body": body + "".join(p(cn(i), **INDENT) for i in range(4)), "final_sect": sect(grid="lines")}


def long_row(paras: int):
    def build():
        rows = [row([cell("项目", WIDTHS[0]), cell(cn(0)[:20], WIDTHS[1] + WIDTHS[2], span=2)]), multi_para_row(paras, False)]
        lead = "".join(p(cn(i), **INDENT) for i in range(3))
        return {"body": lead + table(rows, WIDTHS) + p(cn(5), **INDENT), "final_sect": sect(grid="lines")}
    return build


def nested():
    inner = table([row([cell(cn(i)[:8], 1400), cell(cn(i + 1)[:20], 2200)]) for i in range(4)], [1400, 2200])
    outer_rows = [row([cell(str(i + 1), WIDTHS[0]), cell(p("") + inner + p(""), WIDTHS[1] + WIDTHS[2], span=2)]) for i in range(6)]
    body = p([r("嵌套表格", b=True)], jc="center") + table(outer_rows, WIDTHS)
    return {"body": body + "".join(p(cn(i), **INDENT) for i in range(6)), "final_sect": sect(grid="lines")}


SAMPLES = {
    "x1_float_y6091_e15": ("浮动表格 tblpY=6091 + 首行 15 个空段", float_tall(6091, 15)),
    "x2_float_y6761_e42": ("浮动表格 tblpY=6761 + 首行 42 个空段（行高超一页）", float_tall(6761, 42)),
    "x3_float_y2000_e30": ("浮动表格 tblpY=2000 + 首行 30 个空段", float_tall(2000, 30)),
    "x4_float_y6091_e42": ("浮动表格 tblpY=6091 + 首行 42 个空段", float_tall(6091, 42)),
    "x5_inline_e42": ("非浮动对照：首行 42 个空段", float_tall(None, 42)),
    "x6_inline_e15": ("非浮动对照：首行 15 个空段", float_tall(None, 15)),
    "x7_header_cantsplit": ("跨页表格：tblHeader 标题行重复、cantSplit 隔行", header_cantsplit),
    "x8_long_row60": ("单行 60 段（行高超一页，允许跨页）", long_row(60)),
    "x9_nested": ("嵌套表格", nested),
    # 变前文长度：区分「与已排文字重叠」和「本页放不下」两个条件
    "x10_float_y2000_e30_lead0": ("浮动表格 tblpY=2000 + 30 空段，无前文", float_tall(2000, 30, 0)),
    "x11_float_y6091_e42_lead3": ("浮动表格 tblpY=6091 + 42 空段，前文 3 段（不重叠）", float_tall(6091, 42, 3)),
    "x12_float_y6091_e15_lead9": ("浮动表格 tblpY=6091 + 15 空段，前文 9 段（重叠）", float_tall(6091, 15, 9)),
    "x13_float_y6761_e15_lead3": ("浮动表格 tblpY=6761 + 15 空段，前文 3 段", float_tall(6761, 15, 3)),
}
