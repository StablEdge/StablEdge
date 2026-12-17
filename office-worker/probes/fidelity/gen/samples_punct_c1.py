"""样例 y21（第 2 阶段 C1 批）：settings.xml 的 compat 开关与行尾标点悬挂 / 行首行尾禁则。

r19 已排除 noPunctuationKerning 与 doNotCompress；语料里写了 doNotWrapTextWithPunct 的文档总与
doNotUseEastAsianBreakRules、useAltKinsokuLineBreakRules 一起出现。这里每份只加一个（或一组）开关，
其余与 r19_hang_nc_c14 相同（compat14、doNotCompress、docGrid 只有 linePitch），4 组字体字号（宋体 / 仿宋 × 10.5 / 16pt）：
- hang：n 个汉字 + “，” + 汉字，可用宽 n+slack em（slack = 0.3 / 0.6）× 两端 / 左对齐。
  第 1 行 n+1 字 = 悬挂；n 字 = 逗号落到下行行首（禁则不生效）；n−1 字 = 推走前一个字（不悬挂、禁则生效）。
- nohang：同上但 overflowPunct=0（不许悬挂），只看禁则：n 字 = 逗号行首；n−1 字 = 推走。
- open：n−1 个汉字 + “（” + 汉字，可用宽 n+slack em：n 字 = 开括号留在行尾；n−1 字 = 推走。
第二轮（第一轮只有 useAltKinsokuLineBreakRules 让「，」不悬挂）：该开关在 compat15 / 12 下、以及
「。、；）」”」逐个做行尾标点（marks，两端对齐）时是否同样不悬挂，另有不写开关的 marks 对照。
"""

from ooxml_body import p, r
from ooxml_package import sect, settings_xml, styles_xml
from sample_base import CHARS_PER_LINE, COMPAT_15, FONTS, SLACKS, ideographs, right_indent, with_hint

WRAP = "<w:doNotWrapTextWithPunct/>"
EA_RULES = "<w:doNotUseEastAsianBreakRules/>"
ALT_KINSOKU = "<w:useAltKinsokuLineBreakRules/>"
TAIL = 8
MARKS = "。、；）」”"


def _para(text: str, font: str, sz: int, width_em: float, jc: str, overflow: bool = True) -> str:
    run = with_hint(r(text, eastAsia=font, latin="Times New Roman", sz=sz), "eastAsia")
    raw = "" if overflow else '<w:overflowPunct w:val="0"/>'
    return p([run], jc=jc, right=right_indent(sz, width_em), firstLine=0, left=0, raw_text=raw)


def _settings(flags: str, compat: int | None, compress: bool) -> str:
    settings = settings_xml()
    if compat is None:
        settings = settings.replace(COMPAT_15, "", 1)
    elif compat != 15:
        settings = settings.replace(COMPAT_15, COMPAT_15.replace('w:val="15"', f'w:val="{compat}"'), 1)
    if not compress:
        settings = settings.replace('w:val="compressPunctuation"', 'w:val="doNotCompress"', 1)
    return settings.replace("<w:compat>", "<w:compat>" + flags, 1)


def punct_compat_doc(flags: str, compat: int | None = 14, compress: bool = False, marks: str | None = None,
                     grid: str | None = None):
    """marks 给出时只排 hang 段（两端对齐），行尾标点逐个换成 marks 里的字；grid 是 docGrid 的 type（y23 用）。"""
    def build():
        parts, labels = [], []
        doc = {"flags": flags.replace("<w:", "").replace("/>", " ").strip(), "compat": compat, "compress": compress,
               "grid": grid or "none"}
        for font, sz in FONTS:
            n = CHARS_PER_LINE[sz]
            if marks:
                for mark in marks:
                    for slack in SLACKS:
                        parts.append(_para(ideographs(n) + mark + ideographs(TAIL), font, sz, n + slack, "both"))
                        labels.append({"kind": "hang", "mark": mark, "slack": slack, "jc": "both", "font": font,
                                       "sz": sz, "n": n, **doc})
                continue
            for jc in ("both", "left"):
                for slack in SLACKS:
                    parts.append(_para(ideographs(n) + "，" + ideographs(TAIL), font, sz, n + slack, jc))
                    labels.append({"kind": "hang", "slack": slack, "jc": jc, "font": font, "sz": sz, "n": n, **doc})
            for slack in SLACKS:
                parts.append(_para(ideographs(n) + "，" + ideographs(TAIL), font, sz, n + slack, "both", False))
                labels.append({"kind": "nohang", "slack": slack, "jc": "both", "font": font, "sz": sz, "n": n, **doc})
                parts.append(_para(ideographs(n - 1) + "（" + ideographs(TAIL), font, sz, n + slack, "both"))
                labels.append({"kind": "open", "slack": slack, "jc": "both", "font": font, "sz": sz, "n": n, **doc})
        return {"body": "".join(parts), "final_sect": sect(grid=grid), "styles": styles_xml(sz=21),
                "settings": _settings(flags, compat, compress), "labels": labels}

    return build


SAMPLES = {
    "y21_punct_base_c14": ("对照：不写下列 compat 开关，compat14 doNotCompress", punct_compat_doc("")),
    "y21_punct_wrap_c14": ("只写 doNotWrapTextWithPunct，compat14", punct_compat_doc(WRAP)),
    "y21_punct_ea_c14": ("只写 doNotUseEastAsianBreakRules，compat14", punct_compat_doc(EA_RULES)),
    "y21_punct_alt_c14": ("只写 useAltKinsokuLineBreakRules，compat14", punct_compat_doc(ALT_KINSOKU)),
    "y21_punct_wrap_ea_c14": ("doNotWrapTextWithPunct + doNotUseEastAsianBreakRules，compat14",
                              punct_compat_doc(WRAP + EA_RULES)),
    "y21_punct_all_c14": ("三个开关都写，compat14", punct_compat_doc(WRAP + EA_RULES + ALT_KINSOKU)),
    "y21_punct_wrap_c15": ("只写 doNotWrapTextWithPunct，compat15 compressPunctuation",
                           punct_compat_doc(WRAP, 15, True)),
    "y21_punct_base_c12": ("对照：不写 compatibilityMode（12）", punct_compat_doc("", None)),
    "y21_punct_wrap_c12": ("只写 doNotWrapTextWithPunct，不写 compatibilityMode（12）", punct_compat_doc(WRAP, None)),
    # 第一轮：只有 useAltKinsokuLineBreakRules 让「，」不悬挂；再看 compat15 / 12 与其他可悬挂标点。
    "y21_punct_alt_c15": ("只写 useAltKinsokuLineBreakRules，compat15 compressPunctuation",
                          punct_compat_doc(ALT_KINSOKU, 15, True)),
    "y21_punct_alt_c12": ("只写 useAltKinsokuLineBreakRules，不写 compatibilityMode（12）", punct_compat_doc(ALT_KINSOKU, None)),
    "y21_punct_marks_c14": ("对照：各可悬挂标点行尾，compat14", punct_compat_doc("", marks=MARKS)),
    "y21_punct_alt_marks_c14": ("useAltKinsokuLineBreakRules：各可悬挂标点行尾，compat14",
                                punct_compat_doc(ALT_KINSOKU, marks=MARKS)),
}
