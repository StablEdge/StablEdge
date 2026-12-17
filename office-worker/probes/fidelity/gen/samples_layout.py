"""样例 f–i：段间距与缩进、分页控制、表格、页眉页脚 / 分节 / 分栏。"""

from corpus import cn, mixed
from ooxml_body import cell, field, p, page_break, r, row, table
from ooxml_package import sect, styles_xml

INDENT = {"firstLineChars": 200, "firstLine": 420}


def spacing_indent():
    parts = [p([r("一、段间距", b=True)])]
    for i, (before, after) in enumerate([(0, 0), (240, 0), (0, 240), (240, 240), (156, 156), (480, 120)]):
        parts.append(p(cn(i), before=before, after=after, **INDENT))
    parts.append(p([r("二、按行为单位的段前段后", b=True)]))
    for i, (bl, al) in enumerate([(50, 50), (100, 0), (0, 100), (150, 50)]):
        parts.append(p(cn(i + 3), beforeLines=bl, before=bl * 312 // 100, afterLines=al, after=al * 312 // 100, **INDENT))
    parts.append(p([r("三、缩进", b=True)]))
    parts.append(p(cn(6), firstLineChars=200, firstLine=420))
    parts.append(p(cn(7), leftChars=200, left=420, firstLineChars=200, firstLine=420))
    parts.append(p(cn(8), hangingChars=200, hanging=420, leftChars=200, left=420))
    parts.append(p(cn(9), left=840, right=840))
    parts.append(p([r("四、编号列表", b=True)]))
    for i in range(5):
        parts.append(p(cn(i)[:46], num=(1, 0)))
        if i == 2:
            parts += [p(cn(10)[:30], num=(1, 1)), p(cn(11)[:60], num=(1, 1))]
    for i in range(3):
        parts.append(p(cn(i + 4)[:50], num=(2, 0)))
    parts.append(p([r("五、制表位", b=True)]))
    tabs = [("left", 2520), ("center", 5040), ("right", 8306)]
    for name, dept, phone in [("王晓明", "综合管理部", "8866-2215"), ("李娜", "财务部", "8866-2301"), ("张伟", "技术研发中心", "8866-2450")]:
        parts.append(p(f"{name}\t{dept}\t\t{phone}", tabs=tabs))
    for i in range(4):
        parts.append(p(f"第{i + 1}项\t{mixed(i)[:12]}\t完成"))
    parts.append(p([r("六、段间距相邻规则", b=True)]))
    for i in range(4):
        parts.append(p(cn(i + 2), before=360, after=240, **INDENT))
    parts.append(p(cn(5), before=360, after=240, contextualSpacing=True, **INDENT))
    parts.append(p(cn(6), before=360, after=240, contextualSpacing=True, **INDENT))
    parts.append(p(cn(7), beforeAuto=True, **INDENT))
    return {"body": "".join(parts), "final_sect": sect(grid="lines")}


def pagination():
    parts = []
    for chapter in range(4):
        parts.append(p([r(f"第{chapter + 1}章　总体要求与工作目标", b=True)], style="Heading1"))
        for j in range(5):
            parts.append(p([r(f"{chapter + 1}.{j + 1}　分项工作安排", b=True)], style="Heading2"))
            parts.append(p(cn(chapter + j) + cn(chapter + j + 1), widow=True, **INDENT))
            if j == 2:
                parts.append(p(cn(j) + cn(j + 1) + cn(j + 2), keepLines=True, widow=True, **INDENT))
        if chapter == 1:
            parts.append(p([r(cn(1)), page_break(), r(cn(2))], widow=True, **INDENT))
        parts.append(p("附件：相关材料清单", pageBreakBefore=chapter == 2, widow=True))
    return {"body": "".join(parts), "final_sect": sect(grid="lines")}


def tables():
    widths = [1200, 2600, 1800, 2700]
    head = row([cell(t, w, shade="D9E2F3") for t, w in zip(["序号", "项目名称", "责任部门", "完成情况"], widths, strict=False)], header=True)
    rows = [head]
    for i in range(36):
        h = (None, "atLeast") if i % 3 == 0 else ((600, "exact") if i % 3 == 1 else (700, "atLeast"))
        rows.append(row([cell(str(i + 1), widths[0]), cell(mixed(i)[:18], widths[1]), cell("综合管理部", widths[2]), cell(cn(i)[:30 + i % 4 * 12], widths[3])],
                        height=h[0], rule=h[1]))
    merged = [
        row([cell("类别", 1200, vmerge="restart"), cell("合并单元格（横向跨三列）", 7100, span=3)]),
        row([cell("", 1200, vmerge="continue"), cell("甲", 2600), cell("乙", 1800), cell(cn(2)[:40], 2700)]),
        row([cell("", 1200, vmerge="continue"), cell(cn(3)[:30], 2600), cell("丙", 1800), cell("丁", 2700)]),
    ]
    body = (p([r("表1　重点工作任务分解表", b=True)], jc="center") + table(rows, widths) + p(cn(0), **INDENT)
            + p([r("表2　合并单元格", b=True)], jc="center") + table(merged, widths) + "".join(p(cn(i), **INDENT) for i in range(6)))
    return {"body": body, "final_sect": sect(grid="lines")}


def header_footer_sections():
    header = p([r("某某集团有限公司　内部资料", sz=18)], jc="center")
    footer = p([r("第 ", sz=18), field("PAGE", sz=18), r(" 页　共 ", sz=18), field("NUMPAGES", sz=18), r(" 页", sz=18)], jc="center")
    first = "".join(p(cn(i), **INDENT) for i in range(20))
    landscape = sect(w=16838, h=11906, orient="landscape", top=1800, bottom=1800, left=1440, right=1440, header=True, last=False)
    body = first + p("", sect=sect(header=True, last=False)) + "".join(p(cn(i) + cn(i + 1), **INDENT) for i in range(12)) + p("", sect=landscape)
    body += "".join(p(cn(i + 5), **INDENT) for i in range(10))
    return {"body": body, "final_sect": sect(header=True), "header_xml": header, "footer_xml": footer}


def columns():
    body = p([r("简报（第12期）", b=True, sz=36)], jc="center") + p("", sect=sect(grid="lines", last=False).replace('<w:type w:val="nextPage"/>', '<w:type w:val="continuous"/>'))
    body += "".join(p(cn(i), **INDENT) for i in range(16))
    final = sect(grid="lines", cols=2).replace("<w:sectPr>", '<w:sectPr><w:type w:val="continuous"/>', 1)
    return {"body": body, "final_sect": final, "styles": styles_xml(sz=21)}


SAMPLES = {
    "f1_spacing_indent": ("段前段后、按行间距、缩进、编号、制表位、contextualSpacing", spacing_indent),
    "g1_pagination": ("标题与下段同页、段中不分页、孤行控制、段前分页、分页符", pagination),
    "h1_tables": ("跨页表格、合并单元格、行高固定/最小", tables),
    "i1_header_footer_sections": ("页眉页脚、页码域、分节、横向页", header_footer_sections),
    "i2_columns": ("连续分节 + 两栏", columns),
}
