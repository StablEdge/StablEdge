"""样例 y33（第 2 阶段 C1 批返工）：段前 / 段后「自动」间距（w:beforeAutospacing / w:afterAutospacing）。

起因：公开集里从网页转来的文档（样式「Normal (Web)」带 before=100 + beforeAutospacing=1）段间距比 WPS 小，页内越排越靠上。
每组一种字体字号（宋体 / 仿宋 × 10.5 / 16pt，另加 Calibri 12pt），全部单行短段，相邻两段的基线差 − 行高 = 段间距。

- 只写段前自动 / 只写段后自动 / 两个都写；连续几段都写（相邻取大还是相加）。
- 自动与显式值同时写：显式 30pt（比自动大）、5pt（比自动小）。
- 样式里写自动、段落直接写 0 关掉。
- 与不写自动的大段距相邻（20pt）。
- 空段、两行的段、编号列表项（同一编号、换编号、换级）、contextualSpacing；不带自动的显式段后 + 段前。
- 单元格里：只有一段、三段都写、夹在中间；旁边一格放不带段距的同字号段落作参照。

五份文档：缺省（compat15、无网格）、行网格、compat 里加 doNotUseHTMLParagraphAutoSpacing、不写 compatibilityMode、后两项同时。
样例 y34：contextualSpacing。测试段之间用另一种样式（Sep）的无段距段隔开；看带 contextualSpacing 的段与同样式 / 不同样式
的前后段之间还剩多少段距（哪一侧的段前 / 段后被去掉），样式里写、与自动段距同写、列表项各一组；三份（compat15、加
doNotUseHTMLParagraphAutoSpacing、不写 compatibilityMode）。

样例 y35：排在页首的段落加不加段前。每页一个测试段，分页方式四种（pageBreakBefore、前段末尾分页符、本段开头分页符、
分节符），段前四种（不写、15pt、自动、自动 + 30pt）；另加文档第一段。四份。
样例 y36：contextualSpacing 与按行数写的段距（beforeLines / afterLines）相邻。三份（无网格类型、行网格、加
doNotUseHTMLParagraphAutoSpacing）。

本模块排在 MODULES 最后，新样例只加在字典末尾（ideographs 取字有全局种子）。
"""

from ooxml_body import p, page_break, r
from ooxml_package import sect, styles_xml
from sample_base import ideographs
from samples_punct_c1 import _settings
from samples_tables_c1 import para, run, tbl, tc, tr

GROUPS = [("宋体", 21), ("仿宋", 32), ("宋体", 32), ("仿宋", 21), ("Calibri", 24)]
AUTO = {"beforeAutospacing": 1, "afterAutospacing": 1}
WEB_STYLE = (
    '<w:style w:type="paragraph" w:styleId="AutoWeb"><w:name w:val="Normal (Web)"/><w:basedOn w:val="Normal"/>'
    '<w:pPr><w:spacing w:before="100" w:beforeAutospacing="1" w:after="100" w:afterAutospacing="1"/></w:pPr></w:style>'
)
NO_HTML_AUTO = "<w:doNotUseHTMLParagraphAutoSpacing/>"
LATIN_WORDS = ("amber", "birch", "cedar", "delta", "ember", "fjord", "grove", "haven", "inlet", "jetty", "knoll", "ledge")
_latin_seq = [0]


def _text(font: str, n: int = 6) -> str:
    if font != "Calibri":
        return ideographs(n)
    _latin_seq[0] += 1
    k = _latin_seq[0]
    return " ".join(LATIN_WORDS[(k + i) % len(LATIN_WORDS)] for i in range(2)) + f" {k}"


# (标签, 段落属性)；None = 不带任何段距的参照段。
FLOW_CASES = [
    ("plain", None), ("plain", None),
    ("beforeAuto", {"beforeAutospacing": 1}), ("plain", None),
    ("afterAuto", {"afterAutospacing": 1}), ("plain", None),
    ("both", AUTO), ("both", AUTO), ("both", AUTO), ("plain", None),
    ("beforeAuto before600", {"beforeAutospacing": 1, "before": 600}), ("plain", None),
    ("afterAuto after600", {"afterAutospacing": 1, "after": 600}), ("plain", None),
    ("beforeAuto before100", {"beforeAutospacing": 1, "before": 100}), ("plain", None),
    ("style", {"style": "AutoWeb"}), ("style", {"style": "AutoWeb"}),
    ("style auto=0 before100 after100", {"style": "AutoWeb", "beforeAutospacing": 0, "afterAutospacing": 0,
                                         "before": 100, "after": 100}),
    ("style auto=0 before100 after100", {"style": "AutoWeb", "beforeAutospacing": 0, "afterAutospacing": 0,
                                         "before": 100, "after": 100}),
    ("plain", None),
    ("after400", {"after": 400}), ("both", AUTO), ("before400", {"before": 400}), ("plain", None),
    ("empty both", {**AUTO, "empty": True}), ("plain", None),
    ("twoLines both", {**AUTO, "lines": 2}), ("plain", None),
    ("list both", {**AUTO, "num": (1, 0)}), ("list both", {**AUTO, "num": (1, 0)}), ("list both", {**AUTO, "num": (1, 0)}),
    ("plain", None),
    ("contextual both", {**AUTO, "contextualSpacing": True}), ("contextual both", {**AUTO, "contextualSpacing": True}),
    ("plain", None),
    # 不带自动的显式段距相邻：取大还是相加（随 doNotUseHTMLParagraphAutoSpacing 变）。
    ("after200", {"after": 200}), ("before300", {"before": 300}), ("plain", None),
    # 列表：换一个编号实例、换一级。
    ("list both", {**AUTO, "num": (1, 0)}), ("list2 both", {**AUTO, "num": (2, 0)}), ("plain", None),
    ("list both", {**AUTO, "num": (1, 0)}), ("list lvl1 both", {**AUTO, "num": (1, 1)}), ("plain", None),
    ("list after200", {"after": 200, "num": (1, 0)}), ("list before300", {"before": 300, "num": (1, 0)}), ("plain", None),
]
# 每行两格：左格测试段、右格同字号参照段（都不带段距）。
CELL_CASES = [
    ("cell single both", [AUTO]),
    ("cell three both", [AUTO, AUTO, AUTO]),
    ("cell middle both", [None, AUTO, None]),
    ("cell style", [{"style": "AutoWeb"}, {"style": "AutoWeb"}]),
    ("cell plain", [None, None]),
]


def _para(font: str, sz: int, props: dict | None, wide: bool = True) -> str:
    k = dict(props or {})
    lines = k.pop("lines", 1)
    if k.pop("empty", False):
        mark = f'<w:rFonts w:ascii="{font}" w:hAnsi="{font}" w:eastAsia="{font}"/><w:sz w:val="{sz}"/><w:szCs w:val="{sz}"/>'
        return p("", jc="left", firstLine=0, left=0, mark=mark, **k)
    text = _text(font)
    if lines == 2:
        # 两行：第一行排满（宋体 10.5pt 一行 39 个字起），汉字多取一些；西文重复词。
        text = ideographs(70 if sz < 30 else 45) if font != "Calibri" else " ".join([text] * 9)
    return para(text, font, sz, **k)


def autospacing_doc(grid: str | None = None, flags: str = "", compat: int | None = 15):
    def build():
        parts, labels = [], []

        def add(xml: str, label: dict) -> None:
            parts.append(xml)
            labels.append(label)

        for font, sz in GROUPS:
            add(p([r(f"{font}{sz}")], jc="left", firstLine=0, left=0), {"kind": "caption"})
            for case, props in FLOW_CASES:
                add(_para(font, sz, props), {"kind": "flow", "case": case, "font": font, "sz": sz})
            rows = []
            for _case, cells in CELL_CASES:
                left = "".join(_para(font, sz, props) for props in cells)
                right = "".join(_para(font, sz, None) for _ in cells)
                rows.append(tr([tc(left, 3000), tc(right, 3000)]))
            parts.append(tbl(rows, [3000, 3000]))
            for case, cells in CELL_CASES:
                for side in ("test", "ref"):
                    for i in range(len(cells)):
                        labels.append({"kind": "cell", "case": case, "side": side, "index": i, "font": font, "sz": sz})
        labels.append({"kind": "tail"})
        styles = styles_xml().replace("</w:styles>", WEB_STYLE + "</w:styles>")
        return {"body": "".join(parts) + p(""), "final_sect": sect(grid=grid), "styles": styles,
                "settings": _settings(flags, compat, True), "labels": labels}

    return build


# ---- y34 contextualSpacing（同样式的相邻段之间不加段距）----
CTX_STYLES = (
    '<w:style w:type="paragraph" w:styleId="Sep"><w:name w:val="Sep"/><w:basedOn w:val="Normal"/></w:style>'
    '<w:style w:type="paragraph" w:styleId="Other"><w:name w:val="Other"/><w:basedOn w:val="Normal"/></w:style>'
    '<w:style w:type="paragraph" w:styleId="CtxStyle"><w:name w:val="CtxStyle"/><w:basedOn w:val="Normal"/>'
    '<w:pPr><w:contextualSpacing/><w:spacing w:before="200" w:after="200"/></w:pPr></w:style>'
)
CTX = {"contextualSpacing": True}
SEP = ("plain", {"style": "Sep"})
# 每组用「Sep」样式的无段距段隔开（与测试段不同样式）；测试段缺省是 Normal。
CTX_CASES = [
    SEP, SEP,
    ("ctx after200", {**CTX, "after": 200}), ("before300", {"before": 300}), SEP,
    ("after200", {"after": 200}), ("ctx before300", {**CTX, "before": 300}), SEP,
    ("ctx after200", {**CTX, "after": 200}), ("ctx before300", {**CTX, "before": 300}), SEP,
    ("ctx after200", {**CTX, "after": 200}), ("other before300", {"before": 300, "style": "Other"}), SEP,
    ("other after200", {"after": 200, "style": "Other"}), ("ctx before300", {**CTX, "before": 300}), SEP,
    ("ctx after200", {**CTX, "after": 200}), ("normal", {}), SEP,
    ("after200", {"after": 200}), ("ctx", dict(CTX)), SEP,
    ("normal", {}), ("ctx before300", {**CTX, "before": 300}), SEP,
    ("ctx before300 after200", {**CTX, "before": 300, "after": 200}), SEP,
    ("ctxStyle", {"style": "CtxStyle"}), ("ctxStyle", {"style": "CtxStyle"}), ("ctxStyle", {"style": "CtxStyle"}), SEP,
    ("ctxStyle", {"style": "CtxStyle"}), ("before300", {"before": 300}), SEP,
    ("ctx auto", {**CTX, **AUTO}), ("auto", dict(AUTO)), SEP,
    ("auto", dict(AUTO)), ("ctx auto", {**CTX, **AUTO}), SEP,
    ("ctx list after200", {**CTX, "after": 200, "num": (1, 0)}), ("ctx list before300", {**CTX, "before": 300, "num": (1, 0)}),
    ("list before300", {"before": 300, "num": (1, 0)}), SEP,
]


# y36：contextualSpacing 与按行数写的段距（beforeLines / afterLines）相邻。
BL100 = {"beforeLines": 100, "before": 312}
CTX_LINES_CASES = [
    SEP, SEP,
    ("beforeLines100", dict(BL100)), SEP,
    ("ctx after240", {**CTX, "after": 240}), ("beforeLines100", dict(BL100)), SEP,
    ("ctx after100", {**CTX, "after": 100}), ("beforeLines100", dict(BL100)), SEP,
    ("ctx after400", {**CTX, "after": 400}), ("beforeLines100", dict(BL100)), SEP,
    ("ctx after240", {**CTX, "after": 240}), ("before312", {"before": 312}), SEP,
    ("ctx after100", {**CTX, "after": 100}), ("before312", {"before": 312}), SEP,
    ("ctx after240", {**CTX, "after": 240}), ("beforeLines50", {"beforeLines": 50, "before": 156}), SEP,
    ("ctx afterLines100", {**CTX, "afterLines": 100, "after": 312}), ("before400", {"before": 400}), SEP,
    ("afterLines100", {"afterLines": 100, "after": 312}), ("ctx beforeLines100", {**CTX, **BL100}), SEP,
    ("after240", {"after": 240}), ("beforeLines100", dict(BL100)), SEP,
    ("ctx before240 after240", {**CTX, "before": 240, "after": 240}),
    ("ctx before240 after240", {**CTX, "before": 240, "after": 240}),
    ("beforeLines100 afterLines50", {**BL100, "afterLines": 50, "after": 156}), SEP,
    # 行数与同时写的数值不一致时用哪个；行数写 0 时是否退回数值。
    ("beforeLines100 before100", {"beforeLines": 100, "before": 100}), SEP,
    ("afterLines100 after100", {"afterLines": 100, "after": 100}), SEP,
    ("beforeLines0 before300", {"beforeLines": 0, "before": 300}), SEP,
    ("beforeLines150", {"beforeLines": 150, "before": 468}), SEP,
]


def contextual_doc(flags: str = "", compat: int | None = 15, cases=None, grid: str | None = None, pitch: int = 312):
    def build():
        parts, labels = [], []
        for font, sz in GROUPS:
            parts.append(p([r(f"{font}{sz}")], jc="left", firstLine=0, left=0, style="Sep"))
            labels.append({"kind": "caption"})
            for case, props in cases or CTX_CASES:
                parts.append(_para(font, sz, props))
                labels.append({"kind": "flow", "case": case, "font": font, "sz": sz})
        labels.append({"kind": "tail"})
        styles = styles_xml().replace("</w:styles>", CTX_STYLES + "</w:styles>")
        return {"body": "".join(parts) + p(""), "final_sect": sect(grid=grid, pitch=pitch), "styles": styles,
                "settings": _settings(flags, compat, True), "labels": labels}

    return build


# ---- y35 排在页首的段落：段前加不加 ----
TOP_VARIANTS = [
    ("none", None), ("before300", {"before": 300}), ("beforeAuto", {"beforeAutospacing": 1}),
    ("beforeAuto before600", {"beforeAutospacing": 1, "before": 600}),
]
# pbb：本段 pageBreakBefore；br：前一段末尾是分页符；brIn：分页符在本段开头；sect：前一段带「下一页」分节符。
TOP_BREAKS = ("pbb", "br", "brIn", "sect")


def pagetop_doc(first: tuple, flags: str = "", compat: int | None = 15):
    """first = (字体, 字号, 标签, 段落属性)：文档第一段。其后每页一个测试段（页首），同一种分页方式下与不带段距的那一页比行顶。"""
    def build():
        parts, labels = [], []

        def add(xml: str, label: dict) -> None:
            parts.append(xml)
            labels.append(label)

        font0, sz0, case0, props0 = first
        add(_para(font0, sz0, props0), {"kind": "top", "brk": "docStart", "case": case0, "font": font0, "sz": sz0})
        add(_para(font0, sz0, None), {"kind": "filler"})
        for font, sz in GROUPS[:4]:
            for brk in TOP_BREAKS:
                for case, props in TOP_VARIANTS:
                    k = dict(props or {})
                    if brk == "pbb":
                        k["pageBreakBefore"] = True
                    elif brk == "br":
                        add(p([run(_text(font), font, sz), page_break()], jc="left", firstLine=0, left=0), {"kind": "filler"})
                    elif brk == "sect":
                        add(para(_text(font), font, sz, sect=sect(grid=None, last=False)), {"kind": "filler"})
                    label = {"kind": "top", "brk": brk, "case": case, "font": font, "sz": sz}
                    if brk == "brIn":
                        add(p([page_break(), run(_text(font), font, sz)], jc="left", firstLine=0, left=0, **k), label)
                    else:
                        add(_para(font, sz, k), label)
                    add(_para(font, sz, None), {"kind": "filler"})
        labels.append({"kind": "tail"})
        return {"body": "".join(parts) + p(""), "final_sect": sect(grid=None), "styles": styles_xml(),
                "settings": _settings(flags, compat, True), "labels": labels}

    return build


SAMPLES = {
    "y33_autospacing": ("段前 / 段后自动间距：单写、连写、与显式值并存、样式里写、空段、列表、单元格，compat15 无网格", autospacing_doc()),
    "y33_autospacing_grid": ("同上，行网格 15.6pt", autospacing_doc("lines")),
    "y33_autospacing_nohtml": ("同上，compat 里加 doNotUseHTMLParagraphAutoSpacing", autospacing_doc(None, NO_HTML_AUTO)),
    "y33_autospacing_c12": ("同上，不写 compatibilityMode", autospacing_doc(None, "", None)),
    "y33_autospacing_c12_nohtml": ("同上，不写 compatibilityMode 且加 doNotUseHTMLParagraphAutoSpacing",
                                   autospacing_doc(None, NO_HTML_AUTO, None)),
    "y34_contextual": ("contextualSpacing：与同样式 / 不同样式的前后段、样式里写、与自动段距、列表项，compat15", contextual_doc()),
    "y34_contextual_nohtml": ("同上，compat 里加 doNotUseHTMLParagraphAutoSpacing", contextual_doc(NO_HTML_AUTO)),
    "y34_contextual_c12": ("同上，不写 compatibilityMode", contextual_doc("", None)),
    "y35_pagetop": ("页首段的段前：文档第一段（宋体 10.5 段前 15pt）、pageBreakBefore、分页符后、分节符后，compat15",
                    pagetop_doc(("宋体", 21, "before300", {"before": 300}))),
    "y35_pagetop_auto": ("同上，文档第一段是仿宋 16 自动段前", pagetop_doc(("仿宋", 32, "beforeAuto", {"beforeAutospacing": 1}))),
    "y35_pagetop_nohtml": ("同上，文档第一段是仿宋 10.5 段前 15pt，compat 里加 doNotUseHTMLParagraphAutoSpacing",
                           pagetop_doc(("仿宋", 21, "before300", {"before": 300}), NO_HTML_AUTO)),
    "y35_pagetop_c12": ("同上，文档第一段是宋体 16 自动段前，不写 compatibilityMode",
                        pagetop_doc(("宋体", 32, "beforeAuto", {"beforeAutospacing": 1}), "", None)),
    "y36_contextual_lines": ("contextualSpacing 与 beforeLines / afterLines 相邻，无网格类型（linePitch 312）",
                             contextual_doc(cases=CTX_LINES_CASES)),
    "y36_contextual_lines_grid": ("同上，行网格", contextual_doc(cases=CTX_LINES_CASES, grid="lines")),
    "y36_contextual_lines_nohtml": ("同上，无网格类型，compat 里加 doNotUseHTMLParagraphAutoSpacing",
                                    contextual_doc(NO_HTML_AUTO, cases=CTX_LINES_CASES)),
    "y35_pagetop_c14": ("页首段的段前，文档第一段是宋体 16 段前 15pt，compatibilityMode 14",
                        pagetop_doc(("宋体", 32, "before300", {"before": 300}), "", 14)),
    "y35_pagetop_c12b": ("同上，文档第一段是仿宋 16 段前 15pt，compatibilityMode 12",
                         pagetop_doc(("仿宋", 32, "before300", {"before": 300}), "", 12)),
    "y36_contextual_lines_p400": ("contextualSpacing 与 beforeLines / afterLines 相邻，行网格 20pt",
                                  contextual_doc(cases=CTX_LINES_CASES, grid="lines", pitch=400)),
    "y36_contextual_lines_chars": ("同上，行和字符网格 18pt",
                                   contextual_doc(cases=CTX_LINES_CASES, grid="linesAndChars", pitch=360)),
    "y36_contextual_lines_nogrid400": ("同上，无网格类型（linePitch 400）",
                                       contextual_doc(cases=CTX_LINES_CASES, pitch=400)),
}
