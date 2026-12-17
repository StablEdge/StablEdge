"""样例 y23（第 2 阶段 C1 批返工）：useAltKinsokuLineBreakRules 在哪些文档设置下才让行尾标点不悬挂。

y21 只在「docGrid 不写 type」下量过，且写了该开关的三份分别是 compat14 / 12 + doNotCompress、compat15 + compressPunctuation。
语料里写了该开关的真实文档全是 docGrid type=lines + compressPunctuation + compat ≤ 14，WPS 在这些文档里行尾标点照常悬挂。
这里把三个因子补全：compat 12（不写）/ 14 / 15 × doNotCompress / compressPunctuation × docGrid 无 type / lines，
每份都写该开关（alt）；另有 docGrid=lines 下不写开关的对照（base）。段落结构与 y21 相同（hang / nohang / open，
宋体 / 仿宋 × 10.5 / 16pt）。y21 已有的三种组合不重复。

本模块排在 gen_samples.MODULES 最后：ideographs 的取字序列是全局的，排前面会改掉其他样例的正文。
"""

from ooxml_package import sect, styles_xml
from sample_base import CHARS_PER_LINE, FONTS, ideographs
from samples_punct_c1 import ALT_KINSOKU, _para, _settings, punct_compat_doc

COMPATS = ((None, "c12"), (14, "c14"), (15, "c15"))
IN_Y21 = {(None, False), (14, False), (15, True)}  # y21_punct_alt_c12 / c14 / c15（docGrid 无 type）


def _desc(alt: bool, compat: int | None, compress: bool, grid: str | None) -> str:
    return (
        ("useAltKinsokuLineBreakRules" if alt else "对照：不写开关")
        + f"，compat{compat or 12}，{'compressPunctuation' if compress else 'doNotCompress'}，docGrid {grid or '无 type'}"
    )


def _samples() -> dict:
    out = {}
    for compat, ctag in COMPATS:
        for compress in (False, True):
            ptag = "cp" if compress else "nc"
            for grid in (None, "lines"):
                gtag = "lines" if grid else "nogrid"
                if grid or (compat, compress) not in IN_Y21:
                    out[f"y23_alt_{ctag}_{ptag}_{gtag}"] = (
                        _desc(True, compat, compress, grid), punct_compat_doc(ALT_KINSOKU, compat, compress, grid=grid))
            out[f"y23_base_{ctag}_{ptag}_lines"] = (
                _desc(False, compat, compress, "lines"), punct_compat_doc("", compat, compress, grid="lines"))
    return out


# Word 2003 时代文档常带的一组旧 compat 开关（语料里写了 useAltKinsokuLineBreakRules 的真实文档多数带这一组）。
OLD_FLAGS = "".join(
    f"<w:{name}/>" for name in (
        "useNormalStyleForList", "doNotUseIndentAsNumberingTabStop", "allowSpaceOfSameStyleInTable",
        "doNotSuppressIndentation", "doNotAutofitConstrainedTables", "autofitToFirstFixedWidthCell",
        "displayHangulFixedWidth", "splitPgBreakAndParaMark", "doNotVertAlignCellWithSp",
        "doNotBreakConstrainedForcedTable", "doNotVertAlignInTxbx", "useAnsiKerningPairs", "cachedColBalance",
    )
)
INNER = "，。、；"
TAIL_K = (0, 1, 2, 3)
TAIL_OVERS = (0.45, 0.55, 0.95, 1.05, 1.45, 1.55, 1.95, 2.05)
CAP_K = (1, 2, 3, 4)
CAP_DEFICITS = (0.45, 0.55, 0.95, 1.05, 1.45, 1.55)
TAIL_MARKS = "。、；）”"
MARK_CASES = ((0, 0.45), (0, 0.55), (1, 0.95), (1, 1.05), (2, 1.45), (2, 1.55))


def _with_inner(count: int, k: int) -> str:
    """count 个字，其中 k 个是均匀插入的闭类标点（不相邻、不在末尾）。"""
    head = list(ideographs(count - k))
    for j in range(k):
        head.insert((j + 1) * count // (k + 1), INNER[j % len(INNER)])
    return "".join(head)


def tail_marks_doc(flags: str, compat: int | None):
    """y24 的 tail 段把行尾「，」逐个换成其他可悬挂标点，只取各 k 的临界两侧（MARK_CASES）。"""
    def build():
        parts, labels = [], []
        doc = {"flags": flags.replace("<w:", "").replace("/>", " ").strip(), "compat": compat, "jc": "both"}
        for font, sz in FONTS:
            n = CHARS_PER_LINE[sz]
            for mark in TAIL_MARKS:
                for k, over in MARK_CASES:
                    parts.append(_para(_with_inner(n - 1, k) + mark + ideographs(8), font, sz, n - over, "both"))
                    labels.append({"kind": f"tail{mark}", "k": k, "over": over, "font": font, "sz": sz, "n": n, **doc})
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21),
                "settings": _settings(flags, compat, True), "labels": labels}

    return build


def tail_variant_doc(compat: int, overflow: bool, lang_ea: str):
    """y24 的 tail 段，不写 useAltKinsokuLineBreakRules，改用另外两种「不悬挂」的来源：段落 overflowPunct=0、
    文档缺省东亚语言 en-US（r11）。看挤压容量是否与写开关时相同。"""
    def build():
        parts, labels = [], []
        doc = {"flags": "", "compat": compat, "jc": "both", "overflow": overflow, "lang": lang_ea}
        for font, sz in FONTS:
            n = CHARS_PER_LINE[sz]
            for k in TAIL_K:
                for over in TAIL_OVERS:
                    parts.append(_para(_with_inner(n - 1, k) + "，" + ideographs(8), font, sz, n - over, "both", overflow))
                    labels.append({"kind": "tail", "k": k, "over": over, "font": font, "sz": sz, "n": n, **doc})
        styles = styles_xml(sz=21).replace('w:eastAsia="zh-CN"', f'w:eastAsia="{lang_ea}"')
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles,
                "settings": _settings("", compat, True), "labels": labels}

    return build


def squeeze_capacity_doc(flags: str, compat: int | None, jc: str = "both"):
    """y24：compressPunctuation 下一行能挤多少。
    - tail：第 1 行 n 个字，最后一个是「，」，前 n−1 个字里有 k 个闭类标点；可用宽 n−over em。
      第 1 行 n 字 = 标点留在行尾（悬挂或挤压）；更少 = 推走。
    - cap：前 n 个字里有 k 个闭类标点，第 n+1 个是汉字；可用宽 n+1−d em。第 1 行 n+1 字 = 挤进了这个字。
    """
    def build():
        parts, labels = [], []
        doc = {"flags": flags.replace("<w:", "").replace("/>", " ").strip(), "compat": compat, "jc": jc}
        for font, sz in FONTS:
            n = CHARS_PER_LINE[sz]
            for k in TAIL_K:
                for over in TAIL_OVERS:
                    parts.append(_para(_with_inner(n - 1, k) + "，" + ideographs(8), font, sz, n - over, jc))
                    labels.append({"kind": "tail", "k": k, "over": over, "font": font, "sz": sz, "n": n, **doc})
            for k in CAP_K:
                for d in CAP_DEFICITS:
                    parts.append(_para(_with_inner(n, k) + ideographs(10), font, sz, n + 1 - d, jc))
                    labels.append({"kind": "cap", "k": k, "deficit": d, "font": font, "sz": sz, "n": n, **doc})
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21),
                "settings": _settings(flags, compat, True), "labels": labels}

    return build


SAMPLES = _samples()
SAMPLES.update({
    "y23_alt_old_c11_cp_lines": ("useAltKinsokuLineBreakRules + 一组 Word 2003 旧 compat 开关，compat11，compressPunctuation，docGrid lines",
                                 punct_compat_doc(ALT_KINSOKU + OLD_FLAGS, 11, True, grid="lines")),
    "y23_base_old_c11_cp_lines": ("对照：只写那组旧 compat 开关，compat11，compressPunctuation，docGrid lines",
                                  punct_compat_doc(OLD_FLAGS, 11, True, grid="lines")),
    "y24_cap_alt_c12": ("挤压容量：useAltKinsokuLineBreakRules，compat12", squeeze_capacity_doc(ALT_KINSOKU, None)),
    "y24_cap_alt_c14": ("挤压容量：useAltKinsokuLineBreakRules，compat14", squeeze_capacity_doc(ALT_KINSOKU, 14)),
    "y24_cap_alt_c14_left": ("挤压容量：useAltKinsokuLineBreakRules，compat14，左对齐", squeeze_capacity_doc(ALT_KINSOKU, 14, "left")),
    "y24_cap_alt_c15": ("挤压容量：useAltKinsokuLineBreakRules，compat15", squeeze_capacity_doc(ALT_KINSOKU, 15)),
    "y24_cap_base_c12": ("挤压容量对照：不写开关，compat12", squeeze_capacity_doc("", None)),
    "y24_cap_base_c14": ("挤压容量对照：不写开关，compat14", squeeze_capacity_doc("", 14)),
    "y24_cap_base_c15": ("挤压容量对照：不写开关，compat15", squeeze_capacity_doc("", 15)),
    "y24_marks_alt_c14": ("行尾其他标点的挤压容量：useAltKinsokuLineBreakRules，compat14", tail_marks_doc(ALT_KINSOKU, 14)),
    "y24_marks_alt_c15": ("行尾其他标点的挤压容量：useAltKinsokuLineBreakRules，compat15", tail_marks_doc(ALT_KINSOKU, 15)),
    "y24_tail_nohang_c14": ("行尾标点挤压容量：段落 overflowPunct=0，compat14", tail_variant_doc(14, False, "zh-CN")),
    "y24_tail_nohang_c15": ("行尾标点挤压容量：段落 overflowPunct=0，compat15", tail_variant_doc(15, False, "zh-CN")),
    "y24_tail_enus_c14": ("行尾标点挤压容量：缺省东亚语言 en-US，compat14", tail_variant_doc(14, True, "en-US")),
    "y24_tail_enus_c15": ("行尾标点挤压容量：缺省东亚语言 en-US，compat15", tail_variant_doc(15, True, "en-US")),
})
