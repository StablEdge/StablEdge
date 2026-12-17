"""样例 a–e：行距、混排、字体、字号、文档网格。每个函数返回 write_docx 的关键字参数。"""

from corpus import cn, cn_run, mixed
from ooxml_body import p, r
from ooxml_package import sect, styles_xml

BODY_INDENT = {"firstLineChars": 200, "firstLine": 480}


def _body(count: int, start: int = 0, **k) -> str:
    return "".join(p(text, **BODY_INDENT, **k) for text in cn_run(count, start))


def _title(text: str, sz: int = 32) -> str:
    return p([r(text, b=True, sz=sz, eastAsia="黑体")], jc="center")


def line_rule(sz: int, line: int | None, rule: str | None, grid: str | None = None):
    def build():
        spacing = {"line": line, "lineRule": rule} if line else {}
        body = _title("关于2026年上半年工作情况的报告") + _body(45, **spacing)
        return {"body": body, "final_sect": sect(grid=grid), "styles": styles_xml(sz=sz)}

    return build


def mixed_justify():
    body = _title("项目进展情况说明") + "".join(p(mixed(i), **BODY_INDENT) for i in range(24))
    return {"body": body, "final_sect": sect(grid=None), "styles": styles_xml(sz=21)}


FONT_PAIRS = [("Times New Roman", "宋体"), ("Calibri", "等线"), ("Arial", "微软雅黑"), ("Cambria", "楷体")]


def font_pairs():
    parts = []
    for latin, ea in FONT_PAIRS:
        parts.append(p([r(f"{latin} + {ea}", b=True, latin=latin, eastAsia=ea)]))
        for i in range(4):
            parts.append(p([r(mixed(i + len(parts)), latin=latin, eastAsia=ea)], **BODY_INDENT))
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21)}


def sizes_in_line():
    parts = []
    for i in range(6):
        parts.append(
            p([r("第", sz=28), r(f"{i + 1}", sz=44, b=True), r("章　", sz=28), r("总体要求", sz=36, eastAsia="黑体"), r("（试行）", sz=21)], jc="center")
        )
        parts.append(p([r(cn(i)[:40]), r("注", sz=21), r(f"{i + 1}", vert="superscript"), r(cn(i + 1)[:30])], **BODY_INDENT))
        parts.append(p([r("建筑面积为1,250m"), r("2", vert="superscript"), r("，化学式H"), r("2", vert="subscript"),
                        r("O，"), r(cn(i + 2)[:50]), r("小字说明", sz=15), r(cn(i + 3)[:30], sz=24)], **BODY_INDENT))
        parts.append(p([r(cn(i + 4)[:20]), r("重点强调内容", sz=30, b=True), r(cn(i + 5))], **BODY_INDENT))
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21)}


def grid_doc(grid: str | None, char_space: int | None = None):
    def build():
        parts = [_title("2026年度安全生产工作要点")]
        for i in range(18):
            spacing = {"line": 360, "lineRule": "auto"} if i % 3 == 1 else {}
            if i % 3 == 2:
                parts.append(p(mixed(i), **BODY_INDENT))
            else:
                parts.append(p(cn(i), **BODY_INDENT, **spacing))
        parts.append(p([r(cn(3), sz=24)], **BODY_INDENT))
        parts.append(p([r(cn(4), sz=28)], **BODY_INDENT))
        parts.append(p(cn(5), **BODY_INDENT, snap=False))
        parts += [p(cn(i), **BODY_INDENT) for i in range(6, 14)]
        return {"body": "".join(parts), "final_sect": sect(grid=grid, char_space=char_space), "styles": styles_xml(sz=21)}

    return build


SAMPLES = {
    "a1_single_xiaosi": ("宋体小四 单倍 无网格", line_rule(24, None, None)),
    "a2_onehalf_xiaosi": ("宋体小四 1.5 倍 无网格", line_rule(24, 360, "auto")),
    "a3_exact20_xiaosi": ("宋体小四 固定值 20 磅", line_rule(24, 400, "exact")),
    "a4_atleast_wuhao": ("宋体五号 最小值 18 磅", line_rule(21, 360, "atLeast")),
    "a5_single_wuhao": ("宋体五号 单倍 无网格", line_rule(21, None, None)),
    "b1_mixed_justify": ("中英数字混排 两端对齐", mixed_justify),
    "c1_font_pairs": ("西文/东亚字体不同同行混排", font_pairs),
    "d1_sizes_in_line": ("同段不同字号、上下标", sizes_in_line),
    "e1_grid_lines": ("docGrid lines 312（Word 中文默认）", grid_doc("lines")),
    "e2_grid_lines_chars": ("docGrid linesAndChars 312 charSpace -849", grid_doc("linesAndChars", -849)),
    "e3_grid_none": ("同 e1 内容 无网格", grid_doc(None)),
}
