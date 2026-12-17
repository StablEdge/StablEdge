"""样例 y37 / y38（第 2 阶段 C1 批返工）：行尾连排两个闭类标点的挤压容量；行内只有中西文间距时能否压缩。

y37：y24 只量过「推走单元末尾恰有一个留在行尾的标点」。真实文档里常见「…字）、」「…字》。」两个连排：
第 1 行 n 个字，最后两个是连排的闭类标点，前 n−2 个字里有 k 个闭类标点；可用宽 n−over em。
over < 1 时只有第二个标点放不下；1–2 之间第一个标点就放不下；> 2 时标点前的汉字也放不下。
第 1 行 n 字 = 两个标点都留在行尾；n−3 字 = 连同前一个字推走。
因子：useAltKinsokuLineBreakRules（不悬挂）/ 不写（悬挂）× compat 12 / 14 / 15 × noPunctuationKerning（相邻标点不挤）/ 不写。

y38：r15 只在行内有可挤标点（k ≥ 1）时量过中西文间距不参与挤压。这里行内没有标点（k = 0）：
- glue：前 n+1 项里有 g 组「12」（每组两侧各 0.25em 间距），第 n+1 项是汉字；可用宽 n+1+0.5g−d em。
  第 1 行排进第 n+1 项 = 间距被压缩（或没加）。d 取到 0.5g 两侧，区分「压缩」和「没加间距」。
- lead：首行缩进 2 字，「1.5」+ 5 字 +「3」+ n−10 字（三处间距共 0.75em），可用宽 n−1+0.75−d em。
因子：run 不写 kern（缺省 2）/ kern=0 × 两端 / 左对齐 × compat 14 / 15 × noPunctuationKerning。

本模块排在 gen_samples.MODULES 最后：ideographs 的取字序列是全局的，排前面会改掉其他样例的正文。
"""

from ooxml_body import p, r
from ooxml_package import sect, styles_xml
from sample_base import CHARS_PER_LINE, FONTS, ideographs, right_indent, with_hint
from samples_punct_c1 import ALT_KINSOKU, _settings
from samples_punct_c1b import _with_inner
from samples_rules2b_kern import NO_PUNCT_KERNING

PAIRS = ("）、", "》。")
PAIR_CASES = {
    0: (0.45, 0.55, 0.95, 1.05),
    1: (0.45, 0.95, 1.05, 1.45, 1.55),
    2: (0.95, 1.45, 1.55, 1.95, 2.05),
    4: (1.45, 1.95, 2.05, 2.45, 2.55, 2.95, 3.05),
}
GLUE_GROUPS = (1, 2, 3)
GLUE_BASE = (0.05, 0.15, 0.3, 0.45, 0.55)
LEAD_DEFICITS = (0.05, 0.1, 0.2, 0.3, 0.45, 0.55, 0.7, 0.8)
KERNS = (None, 0)


def _doc_settings(flags: str, compat: int | None, npk: bool) -> str:
    settings = _settings(flags, compat, True)
    if npk:
        settings = settings.replace("<w:characterSpacingControl", NO_PUNCT_KERNING + "<w:characterSpacingControl", 1)
    return settings


def _para(text: str, font: str, sz: int, width_em: float, jc: str, kern: int | None = None, first: int = 0) -> str:
    """西文槽位也用同一款东亚字体：数字和「.」都是半个字宽，宽度可以按 em 精确算。"""
    run = with_hint(r(text, eastAsia=font, latin=font, sz=sz, kern=kern), "eastAsia")
    return p([run], jc=jc, right=right_indent(sz, width_em), firstLine=first, left=0)


def pair_doc(flags: str, compat: int | None, npk: bool):
    def build():
        parts, labels = [], []
        doc = {"flags": flags.replace("<w:", "").replace("/>", " ").strip(), "compat": compat, "npk": npk, "jc": "both"}
        for font, sz in FONTS:
            n = CHARS_PER_LINE[sz]
            for pair in PAIRS:
                for k, overs in PAIR_CASES.items():
                    for over in overs:
                        parts.append(_para(_with_inner(n - 2, k) + pair + ideographs(8), font, sz, n - over, "both"))
                        labels.append({"kind": "pair", "pair": pair, "k": k, "over": over, "font": font, "sz": sz, "n": n, **doc})
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21),
                "settings": _doc_settings(flags, compat, npk), "labels": labels}

    return build


def _glue_text(n: int, g: int) -> str:
    """n+1 项（其中 g 项是「12」，不在首尾、互不相邻）+ 10 个字。"""
    head = list(ideographs(n + 1 - g))
    for j in range(g):
        head.insert((j + 1) * (n + 1) // (g + 1), "12")
    return "".join(head) + ideographs(10)


def glue_doc(compat: int, npk: bool):
    def build():
        parts, labels = [], []
        doc = {"compat": compat, "npk": npk}
        for font, sz in FONTS:
            n = CHARS_PER_LINE[sz]
            for kern in KERNS:
                for jc in ("both", "left"):
                    for g in GLUE_GROUPS:
                        deficits = sorted(set(GLUE_BASE) | {round(0.5 * g - 0.05, 2), round(0.5 * g + 0.05, 2)})
                        for d in deficits:
                            parts.append(_para(_glue_text(n, g), font, sz, n + 1 + 0.5 * g - d, jc, kern))
                            labels.append({"kind": "glue", "g": g, "deficit": d, "kern": kern, "jc": jc, "font": font,
                                           "sz": sz, "n": n, **doc})
                    for d in LEAD_DEFICITS:
                        text = "1.5" + ideographs(5) + "3" + ideographs(n - 10) + ideographs(8)
                        parts.append(_para(text, font, sz, n - 1 + 0.75 - d, jc, kern, first=sz * 20))
                        labels.append({"kind": "lead", "deficit": d, "kern": kern, "jc": jc, "font": font, "sz": sz,
                                       "n": n, **doc})
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21),
                "settings": _doc_settings("", compat, npk), "labels": labels}

    return build


SAMPLES = {
    "y37_pair_alt_c12_npk": ("行尾连排两个标点：useAltKinsokuLineBreakRules + noPunctuationKerning，compat12",
                             pair_doc(ALT_KINSOKU, None, True)),
    "y37_pair_alt_c14_npk": ("行尾连排两个标点：useAltKinsokuLineBreakRules + noPunctuationKerning，compat14",
                             pair_doc(ALT_KINSOKU, 14, True)),
    "y37_pair_alt_c15_npk": ("行尾连排两个标点：useAltKinsokuLineBreakRules + noPunctuationKerning，compat15",
                             pair_doc(ALT_KINSOKU, 15, True)),
    "y37_pair_alt_c14": ("行尾连排两个标点：useAltKinsokuLineBreakRules，compat14（相邻标点照常挤）",
                         pair_doc(ALT_KINSOKU, 14, False)),
    "y37_pair_base_c14_npk": ("行尾连排两个标点对照：不写开关（悬挂）+ noPunctuationKerning，compat14",
                              pair_doc("", 14, True)),
    "y37_pair_base_c15_npk": ("行尾连排两个标点对照：不写开关（悬挂）+ noPunctuationKerning，compat15",
                              pair_doc("", 15, True)),
    "y38_glue_c14": ("行内只有中西文间距（没有标点）时的压缩：compat14", glue_doc(14, False)),
    "y38_glue_c15": ("行内只有中西文间距（没有标点）时的压缩：compat15", glue_doc(15, False)),
    "y38_glue_c14_npk": ("行内只有中西文间距（没有标点）时的压缩：compat14 + noPunctuationKerning", glue_doc(14, True)),
}
