"""样例 y15–y17（第 2 阶段 C1 批）：制表位、文字换行 w:br、页底放得下几行，4 组字体字号（宋体 / 仿宋 × 10.5 / 16pt）。

段落与文档骨架（para / caption / doc）在 samples_tables_c1.py。
"""

from ooxml_body import p, r
from sample_base import ideographs
from samples_tables_c1 import FONTS, caption, doc, para


# ---- y15 制表位 / y16 文字换行（正文宽 8306 twips = 415.3pt，defaultTabStop 420） ----
def tabs_doc():
    parts = []
    for font, sz in FONTS:
        cases = [
            ("default", "甲\t乙乙\t丙丙丙\t丁", {}),
            ("default-long", ideographs(7) + "\t" + ideographs(3), {}),
            ("left3000", ideographs(2) + "\t" + ideographs(4), {"tabs": [("left", 3000)]}),
            ("left1000-past", ideographs(6) + "\t" + ideographs(3), {"tabs": [("left", 1000)]}),
            ("right8306-dot", ideographs(6) + "\t12", {"tabs": [("right", 8306, "dot")]}),
            ("right6000-hyphen", ideographs(4) + "\t" + ideographs(3), {"tabs": [("right", 6000, "hyphen")]}),
            ("center4000", "\t" + ideographs(5), {"tabs": [("center", 4000)]}),
            ("hanging840", "1.\t" + ideographs(40), {"left": 840, "hanging": 840, "firstLine": None}),
            ("indent630", ideographs(1) + "\t" + ideographs(3), {"left": 630}),
            ("both-wrap", ideographs(3) + "\t" + ideographs(60), {"jc": "both"}),
        ]
        parts.append(caption(f"{' '.join(c[0] for c in cases)} {font}{sz}"))
        parts += [para(text, font, sz, **k) for _, text, k in cases]
    return doc(parts)


def br_doc():
    parts = []
    for font, sz in FONTS:
        full = int(415.3 // (sz / 2))
        cases = [
            ("left", ideographs(5) + "\n" + ideographs(10), {}),
            ("both-short", ideographs(5) + "\n" + ideographs(50), {"jc": "both"}),
            ("both-wrap", ideographs(30) + "\n" + ideographs(5), {"jc": "both"}),
            ("trailing", ideographs(6) + "\n", {}),
            ("leading", "\n" + ideographs(6), {}),
            ("double", ideographs(4) + "\n\n" + ideographs(4), {}),
            ("full-line", ideographs(full) + "\n" + ideographs(3), {}),
        ]
        parts.append(caption(f"{' '.join(c[0] for c in cases)} {font}{sz}"))
        parts += [para(text, font, sz, **k) for _, text, k in cases]
    return doc(parts)


# ---- y17 页底放得下几行（A4、上下边距 1440：正文高 697.9pt；Normal 无孤行控制） ----
FIT_SPACINGS = [
    ("exact560", {"line": 560, "lineRule": "exact"}),  # 25 × 28 = 700 > 697.9
    ("exact558", {"line": 558, "lineRule": "exact"}),  # 25 × 27.9 = 697.5 ≤ 697.9
    ("exact600", {"line": 600, "lineRule": "exact"}),  # 23 × 30 = 690，24 × 30 = 720
    ("single", {}),  # 网格 15.6pt
    ("auto360", {"line": 360, "lineRule": "auto"}),
]


def page_fit_doc():
    parts = []
    for font, sz in FONTS:
        per_line = int(415.3 // (sz / 2))
        for name, sp in FIT_SPACINGS:
            parts.append(p([r(f"{name} {font}{sz}")], jc="left", firstLine=0, left=0, pageBreakBefore=bool(parts)))
            parts.append(para(ideographs(per_line * 50), font, sz, **sp))
    return doc(parts)


SAMPLES = {
    "y15_tabs": ("制表位：缺省 420 / 自定义左 / 越过自定义 / 右对齐点前导 / 连字符前导 / 居中 / 悬挂缩进隐含 / 左缩进 / 两端对齐", tabs_doc),
    "y16_line_break": ("文字换行 w:br：左对齐 / 两端对齐短行 / 折行后 / 段末 / 段首 / 连续两个 / 一行放满后", br_doc),
    "y17_page_fit": ("页底放得下几行：固定 28 / 27.9 / 30pt、单倍（网格）、1.5 倍，单段跨页", page_fit_doc),
}
