"""特性矩阵最小样例 l–m：段落边框、编号。

每段的标签写进 labels（按段序号对应）；同一份文档里只变一个维度，其余保持 Word 中文默认。
"""

from corpus import cn
from ooxml_body import p
from ooxml_package import NS, sect, styles_xml

STYLES = styles_xml(sz=24)


def border(sides: dict[str, tuple[int, int]], between: tuple[int, int] | None = None) -> str:
    """sides: {top|left|bottom|right: (线宽 1/8pt, space pt)}。"""
    items = dict(sides)
    if between:
        items["between"] = between
    order = [s for s in ("top", "left", "bottom", "right", "between") if s in items]
    xml = "".join(f'<w:{s} w:val="single" w:sz="{items[s][0]}" w:space="{items[s][1]}" w:color="auto"/>' for s in order)
    return f"<w:pBdr>{xml}</w:pBdr>"


BORDER_CASES = [
    ("none", ""),
    ("bottom sz4 sp1", border({"bottom": (4, 1)})),
    ("bottom sz12 sp1", border({"bottom": (12, 1)})),
    ("bottom sz4 sp4", border({"bottom": (4, 4)})),
    ("bottom sz24 sp8", border({"bottom": (24, 8)})),
    ("top sz4 sp1", border({"top": (4, 1)})),
    ("top sz12 sp6", border({"top": (12, 6)})),
    ("box sz4 sp1", border({s: (4, 1) for s in ("top", "left", "bottom", "right")})),
    ("box sz4 sp1 (adjacent same #1)", border({s: (4, 1) for s in ("top", "left", "bottom", "right")})),
    ("box sz4 sp1 (adjacent same #2)", border({s: (4, 1) for s in ("top", "left", "bottom", "right")})),
    ("box+between #1", border({s: (4, 1) for s in ("top", "left", "bottom", "right")}, between=(4, 1))),
    ("box+between #2", border({s: (4, 1) for s in ("top", "left", "bottom", "right")}, between=(4, 1))),
    ("bottom sz4 sp1 then different", border({"bottom": (4, 1)})),
    ("bottom sz12 sp4 (different)", border({"bottom": (12, 4)})),
    ("none after", ""),
]


def borders_doc():
    parts, labels = [], []
    for i, (label, bdr) in enumerate(BORDER_CASES):
        parts.append(p(cn(i)[:60], raw_border=bdr, after=120))
        labels.append({"pBdr": label})
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": STYLES, "labels": labels}


def _lvl(ilvl: int, fmt: str, text: str, jc: str, left: int, hanging: int, suff: str | None, font: str | None = None) -> str:
    suff_xml = f'<w:suff w:val="{suff}"/>' if suff else ""
    rpr = f'<w:rPr><w:rFonts w:ascii="{font}" w:hAnsi="{font}" w:hint="default"/></w:rPr>' if font else ""
    return (
        f'<w:lvl w:ilvl="{ilvl}"><w:start w:val="1"/><w:numFmt w:val="{fmt}"/>{suff_xml}<w:lvlText w:val="{text}"/>'
        f'<w:lvlJc w:val="{jc}"/><w:pPr><w:ind w:left="{left}" w:hanging="{hanging}"/></w:pPr>{rpr}</w:lvl>'
    )


NUM_CASES = [
    # (numId, 标签, lvl xml 列表)
    (1, "decimal tab left 420/420", [_lvl(0, "decimal", "%1.", "left", 420, 420, None), _lvl(1, "decimal", "%1.%2.", "left", 840, 420, None)]),
    (2, "decimal space", [_lvl(0, "decimal", "%1.", "left", 420, 420, "space")]),
    (3, "decimal nothing", [_lvl(0, "decimal", "%1.", "left", 420, 420, "nothing")]),
    (4, "chineseCounting 、 tab 720/720", [_lvl(0, "chineseCounting", "%1、", "left", 720, 720, None)]),
    (5, "decimal jc=center", [_lvl(0, "decimal", "(%1)", "center", 720, 360, None)]),
    (6, "decimal jc=right", [_lvl(0, "decimal", "%1.", "right", 720, 360, None)]),
    (7, "bullet Symbol 360/360", [_lvl(0, "bullet", "\uf0b7", "left", 360, 360, None, "Symbol")]),
    (8, "bullet Wingdings 420/420", [_lvl(0, "bullet", "\uf06c", "left", 420, 420, None, "Wingdings")]),
    (9, "decimal hanging 180 (number wider than hanging)", [_lvl(0, "decimal", "第%1条", "left", 180, 180, None)]),
]


def numbering_xml() -> str:
    absn = "".join(
        f'<w:abstractNum w:abstractNumId="{nid}"><w:multiLevelType w:val="hybridMultilevel"/>{"".join(lvls)}</w:abstractNum>'
        for nid, _, lvls in NUM_CASES
    )
    nums = "".join(f'<w:num w:numId="{nid}"><w:abstractNumId w:val="{nid}"/></w:num>' for nid, _, _ in NUM_CASES)
    return f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering {NS}>{absn}{nums}</w:numbering>'


def numbering_doc():
    parts, labels = [], []
    for nid, label, lvls in NUM_CASES:
        for k in range(2):
            parts.append(p(cn(nid + k)[:70], num=(nid, 0)))
            labels.append({"num": label})
        if len(lvls) > 1:
            parts.append(p(cn(nid + 2)[:70], num=(nid, 1)))
            labels.append({"num": label + " lvl1"})
        parts.append(p(cn(nid + 3)[:70], num=(nid, 0), left=1260, hanging=420))
        labels.append({"num": label + " + 段落 ind 覆盖 1260/420"})
        parts.append(p(cn(nid + 4)[:70], num=(nid, 0), leftChars=0, left=0, firstLineChars=200, firstLine=480))
        labels.append({"num": label + " + 段落 ind left0 firstLineChars200"})
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": STYLES, "numbering": numbering_xml(), "labels": labels}


SAMPLES = {
    "l1_pbdr": ("段落边框：四边、between、相邻合并、不同线宽与 space", borders_doc),
    "m1_numbering": ("编号：多级、suff、lvlJc、项目符号字体、段落 ind 覆盖", numbering_doc),
}
