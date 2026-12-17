"""第 2 阶段 B 批规则样例 r5–r12 的构造函数（SAMPLES 在 samples_rules2b.py）：挤压容量、各标点悬挂 / 行尾压缩 / 行内挤压、
compat14 文档的挤压与悬挂、加粗与挤压 / 加粗字步进、西文词里的 / - // . 后能否断行。
"""

from ooxml_body import p, r
from ooxml_package import sect, settings_xml, styles_xml
from sample_base import (
    CAP_PUNCT,
    CHARS_PER_LINE,
    COMPAT_15,
    FONTS,
    SLACKS,
    TEXT_WIDTH_TW,
    ideographs,
    right_indent,
    with_hint,
)

CLOSE_PROBES = "，。、；：！？）》」”’"
OPEN_PROBES = "（《「“"
QUOTES = "“”‘’"
CAP_K = (1, 2, 3, 4)
CAP_DEFICITS = (0.3, 0.45, 0.55, 0.7, 0.95, 1.2)
TNR_QUOTE_EM = 0.444  # Times New Roman “” 字宽（1000 单位字形 444）


def _r5_para(text: str, font: str, sz: int, width_em: float, jc: str, hint: str | None) -> str:
    run = with_hint(r(text, eastAsia=font, latin="Times New Roman", sz=sz), hint)
    return p([run], jc=jc, right=right_indent(sz, width_em), firstLine=0, left=0)


def squeeze_doc(compat15: bool, jc: str):
    """挤压容量（k 个闭类标点 × 缺口 d）、各标点能否悬挂 / 行尾压缩 / 行内挤压、开类标点挤压、“、+西文引号”是否挤。"""

    def build():
        parts, labels = [], []

        def add(text: str, font: str, sz: int, width_em: float, hint: str | None = None, **lab):
            parts.append(_r5_para(text, font, sz, width_em, jc, hint))
            labels.append({**lab, "font": font, "sz": sz, "n": CHARS_PER_LINE[sz], "jc": jc, "compat": 15 if compat15 else 14})

        for font, sz in FONTS:
            n = CHARS_PER_LINE[sz]
            for k in CAP_K:
                for d in CAP_DEFICITS:
                    head = list(ideographs(n - k))
                    for j in range(k):
                        head.insert((j + 1) * n // (k + 1), CAP_PUNCT[j % len(CAP_PUNCT)])
                    add("".join(head) + ideographs(10), font, sz, n + 1 - d, kind="cap", k=k, deficit=d)
            for ch in CLOSE_PROBES:
                hint = "eastAsia" if ch in QUOTES else None
                for slack in SLACKS:
                    add(ideographs(n) + ch + ideographs(8), font, sz, n + slack, hint, kind="hang", punct=ch, slack=slack)
                head = ideographs(n - 1)
                add(head[: n // 2] + ch + head[n // 2:] + ideographs(10), font, sz, n + 0.6, hint, kind="sq", punct=ch, deficit=0.4)
            for ch in OPEN_PROBES:
                hint = "eastAsia" if ch in QUOTES else None
                head = ideographs(n - 1)
                add(head[: n // 2] + ch + head[n // 2:] + ideographs(10), font, sz, n + 0.6, hint, kind="sq", punct=ch, deficit=0.4)
            # “、”后接西文引号（无 hint，引号走 Times New Roman 窄字）：前 n+1 项总宽减 0.3em；挤得动“、”才放得下第 n+1 项。
            a = n // 2
            text = ideographs(a) + "、“" + ideographs(3) + "”" + ideographs(n)
            add(text, font, sz, n - 1 + 2 * TNR_QUOTE_EM - 0.3, kind="dun_latin_quote", deficit=0.3)
            add(ideographs(a) + "、" + ideographs(n + 6), font, sz, n + 1 - 0.3, kind="dun_ideograph", deficit=0.3)
        settings = settings_xml()
        if not compat15:
            settings = settings.replace(COMPAT_15, COMPAT_15.replace('w:val="15"', 'w:val="14"'))
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "settings": settings,
                "labels": labels}

    return build


CAP_FINE_K = (2, 3, 4, 6)
CAP_FINE_DEFICITS = (0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9)


def capacity_doc(compat15: bool, jc: str):
    """挤压容量细测：k 个闭类标点（全“，”/ 混合“，。、；”）× 缺口 0.5–0.9em。"""

    def build():
        parts, labels = [], []
        for font, sz in FONTS:
            n = CHARS_PER_LINE[sz]
            for mix in ("，", CAP_PUNCT):
                for k in CAP_FINE_K:
                    for d in CAP_FINE_DEFICITS:
                        head = list(ideographs(n - k))
                        for j in range(k):
                            head.insert((j + 1) * n // (k + 1), mix[j % len(mix)])
                        parts.append(_r5_para("".join(head) + ideographs(10), font, sz, n + 1 - d, jc, None))
                        labels.append({"kind": "cap", "mix": mix, "k": k, "deficit": d, "font": font, "sz": sz, "n": n, "jc": jc,
                                       "compat": 15 if compat15 else 14})
        settings = settings_xml()
        if not compat15:
            settings = settings.replace(COMPAT_15, COMPAT_15.replace('w:val="15"', 'w:val="14"'))
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "settings": settings,
                "labels": labels}

    return build


CAP_GRID_CASES = (("宋体", 21, 20), ("宋体", 21, 30), ("宋体", 32, 20), ("宋体", 32, 12), ("仿宋", 24, 25), ("仿宋", 44, 12))
CAP_GRID_K = (1, 2, 3, 4, 6)
CAP_GRID_DEFICITS = tuple(round(0.45 + 0.05 * i, 2) for i in range(11))


def capacity_size_doc():
    """挤压容量与字号 / 每行字数的关系（compat15 两端对齐）：把字号和每行字数拆开测。"""
    parts, labels = [], []
    for font, sz, n in CAP_GRID_CASES:
        for k in CAP_GRID_K:
            for d in CAP_GRID_DEFICITS:
                head = list(ideographs(n - k))
                for j in range(k):
                    head.insert((j + 1) * n // (k + 1), "，")
                parts.append(_r5_para("".join(head) + ideographs(10), font, sz, n + 1 - d, "both", None))
                labels.append({"kind": "cap", "mix": f"n{n}", "k": k, "deficit": d, "font": font, "sz": sz, "n": n, "jc": "both",
                               "compat": 15})
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "labels": labels}


EXTRA_COMPAT = "".join(
    f'<w:compatSetting w:name="{name}" w:uri="http://schemas.microsoft.com/office/word" w:val="1"/>'
    for name in ("overrideTableStyleFontSizeAndJustification", "enableOpenTypeFeatures", "doNotFlipMirrorIndents"))
R8_FONTS = (("宋体", 21, False), ("黑体", 24, True), ("黑体", 24, False), ("仿宋", 28, False))


def compat14_doc(extra_compat: bool, grid: str | None):
    """compat14 文档的挤压 / 悬挂：真实 Word 2010 文档 compat 块里另有 3 个 compatSetting；再看行网格、黑体加粗、eastAsia hint。"""

    def build():
        parts, labels = [], []
        for font, sz, bold in R8_FONTS:
            n = round(TEXT_WIDTH_TW / (sz * 10)) - 2
            for jc in ("left", "both"):
                for hint in (None, "eastAsia"):
                    for k, d in ((1, 0.4), (3, 0.45)):
                        head = list(ideographs(n - k))
                        for j in range(k):
                            head.insert((j + 1) * n // (k + 1), CAP_PUNCT[j % len(CAP_PUNCT)])
                        run = with_hint(r("".join(head) + ideographs(10), eastAsia=font, latin="Times New Roman", sz=sz, b=bold), hint)
                        parts.append(p([run], jc=jc, right=right_indent(sz, n + 1 - d), firstLine=0, left=0))
                        labels.append({"kind": "sq", "k": k, "deficit": d, "font": font, "sz": sz, "bold": bold, "jc": jc,
                                       "hint": hint or "none", "n": n})
                    run = with_hint(r(ideographs(n) + "，" + ideographs(8), eastAsia=font, latin="Times New Roman", sz=sz, b=bold), hint)
                    parts.append(p([run], jc=jc, right=right_indent(sz, n + 0.3), firstLine=0, left=0))
                    labels.append({"kind": "hang", "slack": 0.3, "font": font, "sz": sz, "bold": bold, "jc": jc, "hint": hint or "none",
                                   "n": n})
        settings = settings_xml().replace(COMPAT_15, COMPAT_15.replace('w:val="15"', 'w:val="14"') + (EXTRA_COMPAT if extra_compat else ""))
        return {"body": "".join(parts), "final_sect": sect(grid=grid), "styles": styles_xml(sz=21), "settings": settings,
                "labels": [{**lab, "extra": extra_compat, "grid": grid or "none"} for lab in labels]}

    return build


BOLD_DEFICITS = (0.1, 0.2, 0.3, 0.4)


def bold_doc(compat15: bool):
    """加粗与挤压：k=1 缺口 0.1–0.4em、行尾压缩（零头 0.6em）、悬挂（零头 0.3em），粗 / 不粗对照。"""

    def build():
        parts, labels = [], []
        for font, sz in FONTS:
            n = CHARS_PER_LINE[sz]
            for bold in (True, False):
                def add(text: str, width_em: float, font: str = font, sz: int = sz, n: int = n, bold: bool = bold, **lab):
                    run = r(text, eastAsia=font, latin="Times New Roman", sz=sz, b=bold)
                    parts.append(p([run], jc="both", right=right_indent(sz, width_em), firstLine=0, left=0))
                    labels.append({**lab, "font": font, "sz": sz, "n": n, "bold": bold, "compat": 15 if compat15 else 14})

                for d in BOLD_DEFICITS:
                    head = ideographs(n - 1)
                    add(head[: n // 2] + "，" + head[n // 2:] + ideographs(10), n + 1 - d, kind="sq", deficit=d)
                for slack in SLACKS:
                    add(ideographs(n) + "，" + ideographs(8), n + slack, kind="hang", slack=slack)
        settings = settings_xml()
        if not compat15:
            settings = settings.replace(COMPAT_15, COMPAT_15.replace('w:val="15"', 'w:val="14"'))
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "settings": settings,
                "labels": labels}

    return build


def bold_pitch_doc():
    """加粗字步进：单行左对齐，汉字 / 全角标点 / 西文各一段，字号 10.5–36pt，从 WPS 导出 PDF 量步进。"""
    parts, labels = [], []
    for font in ("宋体", "黑体", "仿宋"):
        for sz in (21, 32, 44, 72):
            m = TEXT_WIDTH_TW // (sz * 10) - 3
            for bold in (True, False):
                for case, text in (("ideo", ideographs(m)), ("punct", "，。、；" * (m // 4)), ("latin", "abcdefgh" * (m // 4))):
                    parts.append(p([r(text, eastAsia=font, latin="Times New Roman", sz=sz, b=bold)], jc="left", firstLine=0, left=0))
                    labels.append({"case": case, "font": font, "sz": sz, "bold": bold})
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "labels": labels}


BREAK_SEPS = ("/", "-", "//", ".")


def ascii_break_doc():
    """西文词里的 / - // . 后能否断行：第 1 行 n−3 个汉字 + “ab{sep}cdefghij”，可用宽 n em。
    能断则第 1 行以 sep 结尾（n−3+2+len(sep) 字），不能断则整词推走（n−3 字）。"""
    parts, labels = [], []
    for font, sz in FONTS:
        n = CHARS_PER_LINE[sz]
        for jc in ("both", "left"):
            for sep in BREAK_SEPS:
                text = ideographs(n - 3) + f"ab{sep}cdefghij" + ideographs(12)
                run = r(text, eastAsia=font, latin="Times New Roman", sz=sz)
                parts.append(p([run], jc=jc, right=right_indent(sz, n), firstLine=0, left=0))
                labels.append({"kind": "ascii_break", "sep": sep, "font": font, "sz": sz, "jc": jc, "head": n - 3})
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "labels": labels}
