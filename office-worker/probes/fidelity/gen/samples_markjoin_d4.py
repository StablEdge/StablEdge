"""样例 j5：段落标记修订在「最终状态 / 原始状态」下怎么合并段落。

段落标记被删（w:pPr/w:rPr/w:del）：最终状态下这一段与下一段接成一段；段落标记是插入的（w:ins）：
原始状态下同理。这里量：接成的那一段用前一段还是后一段的段落属性（对齐、缩进、段后）。
前后两段的属性差得很开（居中 / 左缩进 100pt + 段后 15pt），从行的横向位置一眼可辨。

每个字体 × 字号一组（2 × 2），每组：
- del_cl：前段居中、标记被删，后段左缩进；del_lc：反过来；
- del_chain：连续两段标记被删（居中、右对齐），第三段左缩进；
- del_empty：前段文字全删、标记被删（居中），后段左缩进；
- del_tail：前段有字、标记被删（居中），后段是空段（左缩进）；
- ins_cl / ins_lc：同 del_cl / del_lc，标记是插入的（看原始状态）；
- ins_whole：整段（文字和标记）都是插入的（居中），后段左缩进。
各例之间隔一行分隔段（固定行距），正文用模块内固定的字，不取全局字序列。
"""

from ooxml_body import cell, dele, ins, p, r, row, table
from ooxml_package import sect, styles_xml

FONTS = ("宋体", "微软雅黑")
SIZES = (21, 28)
CENTER = {"jc": "center", "left": 0, "firstLine": 0}
RIGHT = {"jc": "right", "left": 0, "firstLine": 0}
INDENT = {"jc": "left", "left": 2000, "firstLine": 0, "after": 300}
INS_MARK = '<w:ins w:id="{id}" w:author="张伟" w:date="2026-11-10T09:30:00Z"/>'
_mark_id = [9100]


def _ins_mark() -> str:
    _mark_id[0] += 1
    return INS_MARK.format(id=_mark_id[0])


def _sep(text: str) -> str:
    return p([r(text, sz=18)], jc="left", left=0, firstLine=0, line=240, lineRule="exact")


def _cases(font: str, sz: int):
    f = {"eastAsia": font, "latin": font, "sz": sz}
    run = lambda text: r(text, **f)  # noqa: E731
    yield "del_cl", [p([run("甲段居中")], mark_del="李娜", **CENTER), p([run("乙段缩进")], **INDENT)]
    yield "del_lc", [p([run("甲段缩进")], mark_del="李娜", **INDENT), p([run("乙段居中")], **CENTER)]
    yield "del_chain", [
        p([run("甲段居中")], mark_del="李娜", **CENTER),
        p([run("乙段靠右")], mark_del="李娜", **RIGHT),
        p([run("丙段缩进")], **INDENT),
    ]
    yield "del_empty", [p([dele("甲段全删", **f)], mark_del="李娜", **CENTER), p([run("乙段缩进")], **INDENT)]
    yield "del_tail", [p([run("甲段居中")], mark_del="李娜", **CENTER), p("", **INDENT)]
    yield "ins_cl", [p([run("甲段居中")], mark=_ins_mark(), **CENTER), p([run("乙段缩进")], **INDENT)]
    yield "ins_lc", [p([run("甲段缩进")], mark=_ins_mark(), **INDENT), p([run("乙段居中")], **CENTER)]
    yield "ins_whole", [p([ins(run("甲段新增"))], mark=_ins_mark(), **CENTER), p([run("乙段缩进")], **INDENT)]


def markjoin_doc():
    parts, labels = [], []
    for font in FONTS:
        for sz in SIZES:
            for case, paragraphs in _cases(font, sz):
                parts.append(_sep(f"{case} {font} {sz}"))
                labels.append({"role": "sep", "case": case, "font": font, "sz": sz})
                for index, xml in enumerate(paragraphs):
                    parts.append(xml)
                    labels.append({"role": "abc"[index], "case": case, "font": font, "sz": sz})
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "labels": labels}


WIDTHS = [2800, 2800, 2800]


def _row(texts, f, kind: str = "", only_first: bool = False, tr_del: bool = False) -> str:
    """kind=del：单元格文字和段落标记都删；ins：都是插入的。only_first：只动第一格。tr_del：行本身带删除修订。"""
    cells = []
    for index, text in enumerate(texts):
        revised = kind and (index == 0 or not only_first)
        if revised and kind == "del":
            para = p([dele(text, **f)], mark_del="李娜", jc="left", left=0, firstLine=0)
        elif revised:
            para = p([ins(r(text, **f))], mark=_ins_mark(), jc="left", left=0, firstLine=0)
        else:
            para = p([r(text, **f)], jc="left", left=0, firstLine=0)
        cells.append(cell(para, WIDTHS[index]))
    return row(cells, deleted="李娜" if tr_del else None)


def _table_cases(font: str, sz: int):
    f = {"eastAsia": font, "latin": font, "sz": sz}
    keep = lambda n: _row([f"留{n}甲", f"留{n}乙", f"留{n}丙"], f)  # noqa: E731
    texts = ["改甲", "改乙", "改丙"]
    yield "tbl_markdel", table([keep(1), _row(texts, f, "del"), keep(2)], WIDTHS)
    yield "tbl_markins", table([keep(1), _row(texts, f, "ins"), keep(2)], WIDTHS)
    yield "tbl_partial", table([keep(1), _row(texts, f, "del", only_first=True), keep(2)], WIDTHS)
    yield "tbl_rowdel", table([keep(1), _row(texts, f, "del", tr_del=True), keep(2)], WIDTHS)
    yield "tbl_alldel", table([_row(texts, f, "del"), _row(texts, f, "del")], WIDTHS)
    yield "tbl_allins", table([_row(texts, f, "ins"), _row(texts, f, "ins")], WIDTHS)


def cellmark_doc():
    """单元格段落标记修订（行本身不带修订）：整行 / 整表在最终状态、原始状态下还在不在。"""
    parts, labels = [], []
    for font in FONTS:
        for sz in SIZES:
            for case, xml in _table_cases(font, sz):
                parts.append(_sep(f"{case} {font} {sz}"))
                parts.append(xml)
                labels.append({"role": "sep", "case": case, "font": font, "sz": sz})
    parts.append(_sep("end"))
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "labels": labels}


SAMPLES = {
    "j5_mark_join": ("段落标记被删 / 插入时，最终状态 / 原始状态下接成的段落用哪一段的属性", markjoin_doc),
    "j6_cellmark_rows": ("单元格段落标记全被删 / 全是插入的行与表格，在最终状态 / 原始状态下是否还在", cellmark_doc),
}
