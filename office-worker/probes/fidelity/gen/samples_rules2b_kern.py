"""第 2 阶段 B 批规则样例 r13 / r14：noPunctuationKerning 下的相邻标点挤压与挤压容量；连字符后接数字能否断行。

r13（B6）：变差文档 w_828635c2 / w_572fac98 / w_3c994ad0 / t_floattable_del_empty 和一份本机真实文档的 settings.xml 都有
<w:noPunctuationKerning/>。w_828635c2 里 WPS 不做相邻标点挤压（“”“ 与 ）， 都是全宽），compat14 行内挤压却超过 0.5em
（p36 两个标点挤 0.76em 放进“保）。每份文档：
- cap：前 n 项含 k 个闭类标点、第 n+1 项是汉字，可用宽 n+1−d em；unit=quote 时第 n 项换成“（“不能行尾，推走要连它一起）。
- hang：n 个汉字 + “，”，零头 0.3 / 0.6em。
- adj：左对齐单行，汉字与相邻标点对交替，从 PDF 量步进。
r14（B6）：w_828635c2 p20 URL 里 “-” 后都是数字，WPS 不在这些 “-” 后断行（UAX #14 LB25 HY × NU）。
r15–r20 在 samples_rules2b_glue.py。
"""

from ooxml_body import p, r
from ooxml_package import sect, settings_xml, styles_xml
from sample_base import (
    CAP_PUNCT,
    CHARS_PER_LINE,
    COMPAT_15,
    FONTS,
    SLACKS,
    ideographs,
    right_indent,
    with_hint,
)

KERN_K = (1, 2, 3, 4)
KERN_DEFICITS = (0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.2)
KERN_UNITS = ("ideo", "quote")
OPENER_OF = {"quote": "“", "paren": "（"}
LEFT_UNITS = ("ideo", "quote", "paren")
LEFT_DEFICITS = (0.4, 0.6, 0.8, 1.0, 1.2, 1.5)
# 第二批：unit=quote 在 k ≥ 2 时 1.2em 仍放得进，加大缺口找上限。
QUOTE_DEFICITS = (1.1, 1.3, 1.5, 1.7, 1.9, 2.1, 2.3)
ADJ_PAIRS = ("”“", "），", "。”", "（“")
NO_PUNCT_KERNING = "<w:noPunctuationKerning/>"
HYPHEN_WORDS = ("ab-cdefghij", "ab-12345678", "12-34567890", "12-abcdefgh")


def _para(text: str, font: str, sz: int, width_em: float | None, jc: str, kern: int | None = None) -> str:
    run = with_hint(r(text, eastAsia=font, latin="Times New Roman", sz=sz, kern=kern), "eastAsia")
    right = right_indent(sz, width_em) if width_em is not None else None
    return p([run], jc=jc, right=right, firstLine=0, left=0)


def _cap_text(n: int, k: int, unit: str) -> str:
    head = list(ideographs(n - k))
    for j in range(k):
        head.insert((j + 1) * n // (k + 1), CAP_PUNCT[j % len(CAP_PUNCT)])
    if unit in OPENER_OF:
        head[-1] = OPENER_OF[unit]
    return "".join(head) + ideographs(10)


def kern_doc(compat15: bool, npk: bool, units: tuple[str, ...] = KERN_UNITS, deficits: tuple[float, ...] = KERN_DEFICITS,
             extras: bool = True, jc: str = "both"):
    def build():
        parts, labels = [], []
        doc = {"compat": 15 if compat15 else 14, "npk": npk, "jc": jc}
        for font, sz in FONTS:
            n = CHARS_PER_LINE[sz]
            for unit in units:
                for k in KERN_K:
                    for d in deficits:
                        parts.append(_para(_cap_text(n, k, unit), font, sz, n + 1 - d, jc))
                        labels.append({"kind": "cap", "unit": unit, "k": k, "deficit": d, "font": font, "sz": sz, "n": n, **doc})
            if not extras:
                continue
            for slack in SLACKS:
                parts.append(_para(ideographs(n) + "，" + ideographs(8), font, sz, n + slack, "both"))
                labels.append({"kind": "hang", "slack": slack, "font": font, "sz": sz, "n": n, **doc})
            for pair in ADJ_PAIRS:
                m = n // 3 - 1
                parts.append(_para("".join(ideographs(1) + pair for _ in range(m)), font, sz, None, "left"))
                labels.append({"kind": "adj", "pair": pair, "m": m, "font": font, "sz": sz, **doc})
        settings = settings_xml()
        if npk:
            settings = settings.replace("<w:characterSpacingControl", NO_PUNCT_KERNING + "<w:characterSpacingControl", 1)
        if not compat15:
            settings = settings.replace(COMPAT_15, COMPAT_15.replace('w:val="15"', 'w:val="14"'))
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "settings": settings,
                "labels": labels}

    return build


def hyphen_digit_doc():
    """第 1 行 n−3 个汉字 + 西文词（含 “-”），可用宽 n em：能在 “-” 后断则第 1 行以 “-” 结尾，否则整词推走（n−3 字）。"""
    parts, labels = [], []
    for font, sz in FONTS:
        n = CHARS_PER_LINE[sz]
        for jc in ("both", "left"):
            for word in HYPHEN_WORDS:
                parts.append(_para(ideographs(n - 3) + word + ideographs(12), font, sz, n, jc))
                labels.append({"kind": "hyphen", "word": word, "font": font, "sz": sz, "jc": jc, "head": n - 3})
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "labels": labels}


SAMPLES = {
    "r13_npk_c14": ("noPunctuationKerning：相邻挤压 / 挤压容量 / 悬挂，compat14", kern_doc(False, True)),
    "r13_npk_c15": ("noPunctuationKerning：同上，compat15", kern_doc(True, True)),
    "r13_kern_c14": ("对照：不写 noPunctuationKerning，compat14", kern_doc(False, False)),
    "r13_kern_c15": ("对照：不写 noPunctuationKerning，compat15", kern_doc(True, False)),
    "r13_quote_c14": ("“+汉字 推走单元的挤压上限：缺口 1.1–2.3em，compat14", kern_doc(False, False, ("quote",), QUOTE_DEFICITS, False)),
    "r13_quote_c15": ("同上，compat15", kern_doc(True, False, ("quote",), QUOTE_DEFICITS, False)),
    "r14_hyphen_digit": ("连字符后接数字 / 字母、数字后接连字符能否断行", hyphen_digit_doc),
    # w_57ba3755 p39（compat14 左对齐）「毕业设计|（论文）」WPS 不挤：开引号单元是否要两端对齐。
    "r13_quote_c14_left": ("开引号单元 × 左对齐，compat14", kern_doc(False, False, LEFT_UNITS, LEFT_DEFICITS, False, "left")),
    "r13_quote_c15_left": ("开引号单元 × 左对齐，compat15", kern_doc(True, False, LEFT_UNITS, LEFT_DEFICITS, False, "left")),
    "r13_paren_c14": ("（+汉字 推走单元，两端对齐 compat14", kern_doc(False, False, ("paren",), LEFT_DEFICITS, False)),
}
