"""第 2 阶段 B 批规则样例 r15–r20：行内有中西文间距 / 已相邻挤压的标点对时的挤压上限、docDefaults 的 w:kern、
中西文间距个数 × 挤压容量、挤压与悬挂能否同时用、悬挂 × noPunctuationKerning × 压缩开关、开括号推走单元。

r15（B6）：w_57ba3755 p6 / p43（compat14）行内有中西文间距时 WPS 不按「间距可压 + 0.5em」挤；p39 / w_915e5fc2 p41
「》（」在 WPS 里都是全宽。每份文档：
- glue：cap 行的第 2 字换成 “12”（dn）/ “nn”（de），自然宽多 0.5em 中西文间距，可用宽 n+1.5−d em；
  pair：第 2、3 字换成已知会相邻挤压的 “），”，自然宽（挤后）n+0.5 em，可用宽 n+0.5−d em。
- adj：左对齐单行，汉字与各种相邻标点对交替，从 PDF 量步进。
"""

from ooxml_body import p, r
from ooxml_package import sect, settings_xml, styles_xml
from sample_base import CHARS_PER_LINE, COMPAT_15, FONTS, SLACKS, ideographs, right_indent, with_hint
from samples_rules2b_kern import NO_PUNCT_KERNING, _cap_text, _para

GLUE_K = (1, 2, 3)
GLUE_TAIL = 10
GLUE_VARIANTS = {"dn": ("12", 1.5, (0.2, 0.4, 0.6, 0.8, 1.0)), "de": ("nn", 1.5, (0.2, 0.4, 0.6, 0.8, 1.0)),
                 "pair": ("），", 0.5, (0.1, 0.2, 0.3, 0.4, 0.5, 0.6))}
ADJ_SURVEY = ("》（", "）（", "”（", "》“", "）《", "。（", "，“", "、《", "】【", "”“", "），", "》，", "）。", "”。", "（《",
              "“（", "《“")


def _glue_text(n: int, k: int, variant: str) -> str:
    head = list(_cap_text(n, k, "ideo")[:n])
    insert = GLUE_VARIANTS[variant][0]
    if variant == "pair":
        head[1:3] = list(insert)
    else:
        head[1] = insert
    return "".join(head) + ideographs(GLUE_TAIL)


def _compat_settings(compat15: bool) -> str:
    settings = settings_xml()
    return settings if compat15 else settings.replace(COMPAT_15, COMPAT_15.replace('w:val="15"', 'w:val="14"'))


def glue_doc(compat15: bool):
    """fit_len = 第 n+1 个汉字放得进时第 1 行的字数。"""
    def build():
        parts, labels = [], []
        for font, sz in FONTS:
            n = CHARS_PER_LINE[sz]
            for variant, (_insert, extra, deficits) in GLUE_VARIANTS.items():
                for k in GLUE_K:
                    for d in deficits:
                        text = _glue_text(n, k, variant)
                        parts.append(_para(text, font, sz, n + extra - d, "both"))
                        labels.append({"kind": "glue", "variant": variant, "k": k, "deficit": d, "font": font, "sz": sz,
                                       "n": n, "fit_len": len(text) - GLUE_TAIL + 1, "compat": 15 if compat15 else 14})
            for pair in ADJ_SURVEY:
                m = n // 3 - 1
                parts.append(_para("".join(ideographs(1) + pair for _ in range(m)), font, sz, None, "left"))
                labels.append({"kind": "adj", "pair": pair, "m": m, "font": font, "sz": sz})
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21),
                "settings": _compat_settings(compat15), "labels": labels}

    return build


DEFAULT_KERN = '<w:kern w:val="2"/>'
KERN_SURVEY = ("》（", "）（", "），", "”“", "（《", "。”")


def kern_off_doc(compat15: bool, default_kern: int | None):
    """r16：docDefaults 的 w:kern 换成 default_kern（None = 不写）；每种字体字号各有 run 不写 kern / 写 kern=2 的相邻标点对行，
    以及不写 kern 的 pair cap 行（“），”不挤时自然宽 n+1 em，可用宽 n+0.5−d em）。"""
    def build():
        parts, labels = [], []
        for font, sz in FONTS:
            n = CHARS_PER_LINE[sz]
            for run_kern in (None, 2):
                for pair in KERN_SURVEY:
                    m = n // 3 - 1
                    parts.append(_para("".join(ideographs(1) + pair for _ in range(m)), font, sz, None, "left", run_kern))
                    labels.append({"kind": "adj", "pair": pair, "run_kern": run_kern, "font": font, "sz": sz})
            for k in GLUE_K:
                for d in (0.2, 0.4, 0.6, 0.8, 1.0):
                    text = _glue_text(n, k, "pair")
                    parts.append(_para(text, font, sz, n + 0.5 - d, "both"))
                    labels.append({"kind": "glue", "variant": "pair", "k": k, "deficit": d, "font": font, "sz": sz,
                                   "n": n, "fit_len": len(text) - GLUE_TAIL + 1})
        kern_xml = "" if default_kern is None else f'<w:kern w:val="{default_kern}"/>'
        return {"body": "".join(parts), "final_sect": sect(grid=None),
                "styles": styles_xml(sz=21).replace(DEFAULT_KERN, kern_xml, 1), "settings": _compat_settings(compat15),
                "labels": labels}

    return build


COUNT_POS = {30: (1, 3, 15), 20: (1, 3, 9)}
COUNT_DEFICITS = (0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8)
SPLIT_PAIRS = ("》（", "），", "（《")


def _count_text(n: int, m: int, unit: str) -> str:
    head = list(_cap_text(n, 2, unit)[:n])
    for pos in COUNT_POS[n][:m]:
        head[pos] = "12"
    return "".join(head) + ideographs(GLUE_TAIL)


def _split_pair_para(pair: str, kern_first: bool, font: str, sz: int) -> str:
    """标点对拆在两个 run：只有前字（或只有后字）所在 run 写 kern=2。"""
    runs = []
    for _ in range(CHARS_PER_LINE[sz] // 3 - 1):
        for j, text in enumerate((ideographs(1) + pair[0], pair[1])):
            kern = 2 if (j == 0) == kern_first else None
            runs.append(with_hint(r(text, eastAsia=font, latin="Times New Roman", sz=sz, kern=kern), "eastAsia"))
    return p(runs, jc="left", firstLine=0, left=0)


def glue_count_doc():
    """r17（compat15 两端对齐，k=2）：行内 m 个 “12”（m = 0–3，各带 2 个中西文间距），可用宽 n+1+0.5m−d em；
    unit=quote 时第 n 项是 “。docDefaults 无 kern，另有标点对拆在两个 run、只有一边写 kern 的行。"""
    def build():
        parts, labels = [], []
        for font, sz in FONTS:
            n = CHARS_PER_LINE[sz]
            for unit, counts in (("ideo", (0, 1, 2, 3)), ("quote", (0, 1, 2))):
                for m in counts:
                    for d in COUNT_DEFICITS:
                        text = _count_text(n, m, unit)
                        parts.append(_para(text, font, sz, n + 1 + 0.5 * m - d, "both"))
                        labels.append({"kind": "glue", "variant": f"{unit}-m{m}", "k": 2, "deficit": d, "font": font,
                                       "sz": sz, "n": n, "fit_len": len(text) - GLUE_TAIL + 1})
            for pair in SPLIT_PAIRS:
                for kern_first in (True, False):
                    parts.append(_split_pair_para(pair, kern_first, font, sz))
                    labels.append({"kind": "adj", "pair": pair, "run_kern": "first" if kern_first else "second",
                                   "font": font, "sz": sz})
        return {"body": "".join(parts), "final_sect": sect(grid=None),
                "styles": styles_xml(sz=21).replace(DEFAULT_KERN, "", 1), "settings": _compat_settings(True),
                "labels": labels}

    return build


HANG_K = (1, 2, 3)
HANG_DEFICITS = (0.1, 0.25, 0.4)
# variant -> (第 n 项替换, 第 n+2 项, 放得进时第 1 行字数 − n)
HANG_VARIANTS = {"plain": (None, "", 1), "hang": (None, "，", 2), "paren": ("（", "）", 2)}


def hang_squeeze_doc(compat15: bool):
    """r18：放不下的第 n+1 字后面紧跟可悬挂标点时，WPS 是否仍按挤压放进（挤压 + 悬挂同时用）。
    前 n 项含 k 个闭类标点，可用宽 n+1−d em；plain = 第 n+2 项是汉字（对照），hang = 第 n+2 项是 “，”，
    paren = 第 n 项换成 “（”、第 n+2 项是 “）”（o1 p0「反馈；|（二）」）。"""
    def build():
        parts, labels = [], []
        for font, sz in FONTS:
            n = CHARS_PER_LINE[sz]
            for variant, (nth, after, fit) in HANG_VARIANTS.items():
                for k in HANG_K:
                    for d in HANG_DEFICITS:
                        head = list(_cap_text(n, k, "ideo")[:n])
                        if nth:
                            head[-1] = nth
                        text = "".join(head) + ideographs(1) + after + ideographs(GLUE_TAIL)
                        parts.append(_para(text, font, sz, n + 1 - d, "both"))
                        labels.append({"kind": "glue", "variant": variant, "k": k, "deficit": d, "font": font, "sz": sz,
                                       "n": n, "fit_len": n + fit, "compat": 15 if compat15 else 14})
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21),
                "settings": _compat_settings(compat15), "labels": labels}

    return build


def hang_npk_doc(compat15: bool, npk: bool, compress: bool):
    """r19：行尾悬挂 × noPunctuationKerning × 压缩开关（一份本机真实文档第 4 段：compat14 doNotCompress + npk，WPS 不悬挂）。
    n 个汉字 + “，”，可用宽 n+slack em（slack = 0.3 / 0.6）；悬挂时第 1 行 n+1 字，否则 n−1 字。"""
    def build():
        parts, labels = [], []
        doc = {"compat": 15 if compat15 else 14, "npk": npk, "compress": compress}
        for font, sz in FONTS:
            n = CHARS_PER_LINE[sz]
            for jc in ("both", "left"):
                for slack in SLACKS:
                    parts.append(_para(ideographs(n) + "，" + ideographs(8), font, sz, n + slack, jc))
                    labels.append({"kind": "hang", "slack": slack, "jc": jc, "font": font, "sz": sz, "n": n, **doc})
        settings = _compat_settings(compat15)
        if npk:
            settings = settings.replace("<w:characterSpacingControl", NO_PUNCT_KERNING + "<w:characterSpacingControl", 1)
        if not compress:
            settings = settings.replace('w:val="compressPunctuation"', 'w:val="doNotCompress"', 1)
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "settings": settings,
                "labels": labels}

    return build


UNIT_K = (1, 2, 3, 4)
UNIT_DEFICITS = (0.8, 1.0, 1.2, 1.5, 1.7)
# unit -> (第 n 项替换, 第 n+2 项, 放得进时第 1 行字数 − n, 可用宽在 n+1−d 基础上加的 em, overflowPunct)
UNIT_VARIANTS = {
    "quote": ("“", "", 1, 0, True),
    "paren": ("（", "", 1, 0, True),
    "paren3": ("（", "）", 2, 0, True),
    "paren3_nohang": ("（", "）", 2, 1, False),
}


def open_unit_doc():
    """r20：compat15 两端对齐的开括号推走单元（o1 p0 / o4 p1「反馈；|（二）」：WPS 推走，我方挤进）。
    前 n 项含 k 个闭类标点，第 n 项换成开引号 / 开括号；paren3 在第 n+2 项放 “）”（可悬挂），
    paren3_nohang 同上但 overflowPunct=0、可用宽多 1em（“）”必须排在行内）。缺口 0.8–1.7em 跨过旧「缺口 ≥ 首字宽」保护。"""
    def build():
        parts, labels = [], []
        for font, sz in FONTS:
            n = CHARS_PER_LINE[sz]
            for unit, (nth, after, fit, extra, overflow) in UNIT_VARIANTS.items():
                for k in UNIT_K:
                    for d in UNIT_DEFICITS:
                        head = list(_cap_text(n, k, "ideo")[:n])
                        head[-1] = nth
                        text = "".join(head) + ideographs(1) + after + ideographs(GLUE_TAIL)
                        run = with_hint(r(text, eastAsia=font, latin="Times New Roman", sz=sz), "eastAsia")
                        raw = "" if overflow else '<w:overflowPunct w:val="0"/>'
                        right = right_indent(sz, n + 1 + extra - d)
                        parts.append(p([run], jc="both", right=right, firstLine=0, left=0, raw_text=raw))
                        labels.append({"kind": "unit", "unit": unit, "k": k, "deficit": d, "font": font, "sz": sz,
                                       "n": n, "fit_len": n + fit, "compat": 15})
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21),
                "settings": _compat_settings(True), "labels": labels}

    return build


SAMPLES = {
    "r15_glue_c14": ("行内有中西文间距 / 已相邻挤压的标点对时的挤压上限；各种相邻标点对，compat14", glue_doc(False)),
    "r15_glue_c15": ("同上，compat15", glue_doc(True)),
    # w_57ba3755 / w_915e5fc2 等真实文档里不写 w:kern 的 run 相邻标点全宽，写了 kern=2 的 run（p59「）”」）压半。
    "r16_kern_off_c14": ("docDefaults 不写 w:kern：相邻标点挤压与挤压上限，compat14", kern_off_doc(False, None)),
    "r16_kern_off_c15": ("同上，compat15", kern_off_doc(True, None)),
    "r16_kern_28_c14": ("docDefaults w:kern=28（14pt 起调字距），compat14", kern_off_doc(False, 28)),
    # r15 compat15：行内有中西文间距时挤压容量比 d·N ≤ 34·k·L 小（o1 p12 / p16 同样）；看与间距个数的关系。
    "r17_glue_count_c15": ("compat15 两端对齐：行内中西文间距个数 × 挤压容量；拆开的标点对哪边的 kern 生效", glue_count_doc()),
    # k_* p6「16部署，」（compat15）、o1 p0：WPS 推走，我方挤压 + 悬挂放进。
    "r18_hang_squeeze_c14": ("放不下的字后接悬挂标点：挤压与悬挂能否同时用，compat14", hang_squeeze_doc(False)),
    "r18_hang_squeeze_c15": ("同上，compat15", hang_squeeze_doc(True)),
    "r19_hang_npk_nc_c14": ("行尾悬挂：noPunctuationKerning + doNotCompress，compat14", hang_npk_doc(False, True, False)),
    "r19_hang_nc_c14": ("对照：只有 doNotCompress，compat14", hang_npk_doc(False, False, False)),
    "r19_hang_npk_nc_c15": ("noPunctuationKerning + doNotCompress，compat15", hang_npk_doc(True, True, False)),
    "r20_open_unit_c15": ("compat15 开引号 / 开括号 / （字）推走单元的挤压上限", open_unit_doc()),
}
