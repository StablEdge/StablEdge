"""样例 y43–y44（第 2 阶段 C2 批）：段落边框占多少高度、分节后第一段的段前。

样例 y43：段落边框（w:pBdr）。每组（字体 × 字号）把同一串用例排一遍，用例之间隔一个不带边框的参照段；
每段一行（个别两行 / 空段），量相邻两段首行顶的间距减去参照段的行距，就是边框多占的高度。用例覆盖：
单边（上 / 下，线宽与 space 各两档）、四边、相邻同边框的段落（合并成一组）、between（两段都有 / 只有一段有 /
两段的 between 不同）、缩进不同 / 线宽不同 / 颜色不同的相邻段、只有左右边、空段、双线、排在页首的上边框。
两份：无行网格、行网格 15.6pt。

样例 y44：分节符（下一页）之后第一段的段前加不加。带分节符的段落分「有字 / 空段」，其后第一段分「有字 / 空段」，
段前分「不写 / 15pt / 按行数 0.5 行」；每节一页。两份：compat15、不写 compatibilityMode。

本模块排在 gen_samples.MODULES 最后（ideographs 取字有全局种子）。y43 的边框写法 bdr / box 与四组用例表在 borders_cases_c2a.py。
"""

from borders_cases_c2a import BORDER_CASES, BORDER_CASES_B, BORDER_CASES_C, BORDER_CASES_D, bdr, box
from ooxml_body import p, page_break
from ooxml_package import sect, styles_xml
from samples_para_c1b import GROUPS, NO_HTML_AUTO, _text
from samples_punct_c1 import _settings
from samples_tables_c1 import para, run


def _bordered(font: str, sz: int, border: str, props: dict) -> str:
    k = dict(props)
    lines = k.pop("lines", 1)
    if k.pop("empty", False):
        return p("", raw_border=border, mark=f'<w:rFonts w:ascii="{font}" w:hAnsi="{font}" w:eastAsia="{font}"/><w:sz w:val="{sz}"/>',
                 jc="left", **k)
    text = "\n".join(_text(font) for _ in range(lines))
    k.setdefault("left", 0)
    k.setdefault("firstLine", None if "hanging" in k else 0)
    k.setdefault("jc", "left")
    return p([run(text, font, sz)], raw_border=border, **k)


def borders_doc(grid: str | None, cases: list = BORDER_CASES):
    def build():
        parts, labels = [], []
        for font, sz in GROUPS[:4]:
            for name, items in cases:
                for index, (border, props) in enumerate(items):
                    parts.append(_bordered(font, sz, border, props))
                    labels.append({"kind": "case", "case": name, "n": index, "font": font, "sz": sz})
                parts.append(para(_text(font), font, sz))
                labels.append({"kind": "ref", "case": name, "font": font, "sz": sz})
            # 排在页首：参照页、上边框页。
            for name, border in (("pagetop plain", ""), ("pagetop top 12/6", bdr({"top": (12, 6)})), ("pagetop box", box())):
                parts.append(p([run(_text(font), font, sz)], jc="left", firstLine=0, left=0, raw_border=border, pageBreakBefore=True))
                labels.append({"kind": "case", "case": name, "n": 0, "font": font, "sz": sz})
                parts.append(para(_text(font), font, sz))
                labels.append({"kind": "ref", "case": name, "font": font, "sz": sz})
            parts.append(p([run(_text(font), font, sz)], jc="left", firstLine=0, left=0, pageBreakBefore=True))
            labels.append({"kind": "filler"})
        labels.append({"kind": "tail"})
        return {"body": "".join(parts) + p(""), "final_sect": sect(grid=grid), "styles": styles_xml(),
                "settings": _settings("", 15, True), "labels": labels}

    return build


# 合并组自然跨页：每组先用不带边框的段落排到接近页底，再跟 8 个同边框的段落，看落到下一页页首那段的行顶。
SPLIT_BORDERS = [("box", box()), ("box+btw 4/1", box(between=(4, 1))), ("box 12/6", box(12, 6)),
                 ("bottom 12/6", bdr({"bottom": (12, 6)}))]
SPLIT_FILL = {21: 44, 32: 27}  # 字号 → 铺底段数（A4、上下边距 72pt，单倍行距 13.6 / 20.75pt）


def split_doc():
    def build():
        parts, labels = [], []
        for font, sz in GROUPS[:4]:
            for name, border in SPLIT_BORDERS:
                for index in range(SPLIT_FILL[sz]):
                    parts.append(para(_text(font), font, sz, pageBreakBefore=index == 0))
                    labels.append({"kind": "filler"})
                for index in range(8):
                    parts.append(_bordered(font, sz, border, {}))
                    labels.append({"kind": "split", "case": name, "n": index, "font": font, "sz": sz})
                parts.append(para(_text(font), font, sz))
                labels.append({"kind": "filler"})
        labels.append({"kind": "tail"})
        return {"body": "".join(parts) + p(""), "final_sect": sect(grid=None), "styles": styles_xml(),
                "settings": _settings("", 15, True), "labels": labels}

    return build


# ---- y44 分节后第一段的段前 ----
SECT_BEFORE = [("none", {}), ("before300", {"before": 300}), ("beforeLines50", {"beforeLines": 50, "before": 156})]


def _maybe_empty(font: str, sz: int, empty: bool, **k) -> str:
    if empty:
        mark = f'<w:rFonts w:ascii="{font}" w:hAnsi="{font}" w:eastAsia="{font}"/><w:sz w:val="{sz}"/>'
        return p("", jc="left", mark=mark, **k)
    return p([run(_text(font), font, sz)], jc="left", firstLine=0, left=0, **k)


def secttop_doc(compat: int | None):
    def build():
        parts, labels = [], []
        for font, sz in GROUPS[:4]:
            for sect_empty in (False, True):
                for first_empty in (False, True):
                    for case, props in SECT_BEFORE:
                        base = {"font": font, "sz": sz, "sectEmpty": sect_empty, "firstEmpty": first_empty, "case": case}
                        parts.append(para(_text(font), font, sz))
                        labels.append({"kind": "lead", **base})
                        parts.append(_maybe_empty(font, sz, sect_empty, sect=sect(grid=None, last=False)))
                        labels.append({"kind": "sect", **base})
                        parts.append(_maybe_empty(font, sz, first_empty, **props))
                        labels.append({"kind": "first", **base})
                        parts.append(para(_text(font), font, sz))
                        labels.append({"kind": "follow", **base})
        labels.append({"kind": "tail"})
        return {"body": "".join(parts) + p(""), "final_sect": sect(grid=None), "styles": styles_xml(),
                "settings": _settings("", compat, True), "labels": labels}

    return build


# 排到下一页页首的段落，段前要不要先减去前一段的段后（相邻段距取大的那一步跨不跨页）。
AFTER_KINDS = ("sectText", "sectEmpty", "pbb", "br", "brIn")
AFTER_VALUES = (0, 120, 400)
AFTER_FIRST = (0, 300)


def pagetop_after_doc(compat: int | None, flags: str = ""):
    def build():
        parts, labels = [], []
        for font, sz in GROUPS[:4]:
            for kind in AFTER_KINDS:
                for after in AFTER_VALUES:
                    for before in AFTER_FIRST:
                        base = {"font": font, "sz": sz, "brk": kind, "after": after, "before": before}
                        spacing = {"after": after} if after else {}
                        first = {"before": before} if before else {}
                        parts.append(para(_text(font), font, sz))
                        labels.append({"kind": "lead", **base})
                        if kind == "sectText":
                            parts.append(para(_text(font), font, sz, sect=sect(grid=None, last=False), **spacing))
                        elif kind == "sectEmpty":
                            parts.append(_maybe_empty(font, sz, True, sect=sect(grid=None, last=False), **spacing))
                        elif kind == "br":
                            parts.append(p([run(_text(font), font, sz), page_break()], jc="left", firstLine=0, left=0, **spacing))
                        else:
                            parts.append(para(_text(font), font, sz, **spacing))
                            first["pageBreakBefore"] = kind == "pbb"
                        labels.append({"kind": "prev", **base})
                        if kind == "brIn":
                            parts.append(p([page_break(), run(_text(font), font, sz)], jc="left", firstLine=0, left=0, **first))
                        else:
                            parts.append(para(_text(font), font, sz, **first))
                        labels.append({"kind": "first", **base})
                        parts.append(para(_text(font), font, sz))
                        labels.append({"kind": "follow", **base})
        labels.append({"kind": "tail"})
        return {"body": "".join(parts) + p(""), "final_sect": sect(grid=None), "styles": styles_xml(),
                "settings": _settings(flags, compat, True), "labels": labels}

    return build


SAMPLES = {
    "y43_pbdr_nogrid": ("段落边框占的高度：单边、四边、相邻同边框、between、双线、页首，无行网格", borders_doc(None)),
    "y43_pbdr_grid": ("同上，行网格 15.6pt", borders_doc("lines")),
    "y44_secttop": ("分节符后第一段的段前：分节段有字 / 空段 × 第一段有字 / 空段 × 段前三种，compat15", secttop_doc(15)),
    "y44_secttop_c12": ("同上，不写 compatibilityMode", secttop_doc(None)),
    "y43_pbdr_b": ("段落边框第二组：between 的间距取自哪条边、合并看哪些属性、各线型线宽、合并组跨页",
                   borders_doc(None, BORDER_CASES_B)),
    "y44_pagetop_after": ("页首段的段前与前一段的段后：分节段有字 / 空段、pageBreakBefore、分页符 × 段后 0 / 6 / 20pt × 段前 0 / 15pt，compat15",
                          pagetop_after_doc(15)),
    "y44_pagetop_after_c12": ("同上，不写 compatibilityMode", pagetop_after_doc(None)),
    "y44_pagetop_after_nohtml": ("同上，compat15 且加 doNotUseHTMLParagraphAutoSpacing", pagetop_after_doc(15, NO_HTML_AUTO)),
    "y43_pbdr_c": ("段落边框第三组：nil / none、各线型 × 线宽 0.5 / 1.5 / 6pt", borders_doc(None, BORDER_CASES_C)),
    "y43_pbdr_d": ("段落边框第四组：none / nil 带 space 的边", borders_doc(None, BORDER_CASES_D)),
    "y43_pbdr_split": ("段落边框：同边框的一组段落自然跨页", split_doc()),
}
