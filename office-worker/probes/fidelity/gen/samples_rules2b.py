"""第 2 阶段 B 批规则样例 r：行尾悬挂 / 行内挤压的触发条件、引号字宽、字符网格步距、字符缩放与间距、段前段后与行网格。

每段只测一件事：用右缩进把第 1 行可用宽度卡成“N 个字 + 零头”，看 WPS 第 1 行放下几个字。
- 悬挂（hang）：N 个汉字 + 闭类标点；零头 s=0.3em（标点压半也放不下）/ 0.6em（压半放得下）。
  第 1 行 N+1 字 = 悬挂或行尾压缩；N−1 字 = 标点不能行首，带走前一字。
- 挤压（squeeze）：前 N 个字里含 k 个闭类标点，第 N+1 个是汉字，缺口 d em；第 1 行 N+1 字 = 行内挤压放进了这个字。
标签（samples.json labels）逐段记下因子，供 rules2b.py 统计。

取字与公用常量在 sample_base.py；r5–r12 的构造函数在 samples_rules2b_cap.py（SAMPLES 仍全在本模块）。
"""

from corpus import MIXED_PARAGRAPHS
from ooxml_body import p, r
from ooxml_package import sect, settings_xml, styles_xml
from sample_base import CHARS_PER_LINE, COMPAT_15, FONTS, SLACKS, ideographs, right_indent, with_hint
from samples_rules2b_cap import (
    ascii_break_doc,
    bold_doc,
    bold_pitch_doc,
    capacity_doc,
    capacity_size_doc,
    compat14_doc,
    squeeze_doc,
)

SQUEEZE_CASES = ((1, 0.4), (2, 0.4), (2, 0.9))
PARA_FACTORS = [
    {"jc": jc, "adjust": adjust, "snap": snap, "overflow": overflow}
    for jc in ("both", "left")
    for adjust in (True, False)
    for snap in (True, False)
    for overflow in (True, False)
]


def raw_flags(f: dict) -> str:
    out = "" if f["adjust"] else '<w:adjustRightInd w:val="0"/>'
    return out + ("" if f["overflow"] else '<w:overflowPunct w:val="0"/>')


def probe_para(kind: str, f: dict, font: str, sz: int, **case) -> tuple[str, dict]:
    n = CHARS_PER_LINE[sz]
    if kind == "hang":
        text = ideographs(n) + "，" + ideographs(8)
        width = n + case["slack"]
    else:
        k, deficit = case["k"], case["deficit"]
        head = list(ideographs(n - k))
        for j in range(k):
            head.insert((j + 1) * n // (k + 1), "，" if j == 0 else "。")
        text = "".join(head) + ideographs(10)
        width = n + 1 - deficit
    xml = p([r(text, eastAsia=font, latin="Times New Roman", sz=sz)], jc=f["jc"], snap=False if not f["snap"] else None,
            raw_text=raw_flags(f), right=right_indent(sz, width), firstLine=0, left=0)
    return xml, {"kind": kind, "font": font, "sz": sz, "n": n, **f, **case}


def punct_doc(compress: bool, compat15: bool, grid: str | None, default_sz: int = 21, sizes: tuple[int, ...] = (21, 32),
              lang_ea: str = "zh-CN"):
    def build():
        parts, labels = [], []
        for f in PARA_FACTORS:
            for font, sz in FONTS:
                if sz not in sizes:
                    continue
                for slack in SLACKS:
                    xml, lab = probe_para("hang", f, font, sz, slack=slack)
                    parts.append(xml)
                    labels.append(lab)
                for k, deficit in SQUEEZE_CASES:
                    xml, lab = probe_para("squeeze", f, font, sz, k=k, deficit=deficit)
                    parts.append(xml)
                    labels.append(lab)
        settings = settings_xml()
        if not compress:
            settings = settings.replace('w:val="compressPunctuation"', 'w:val="doNotCompress"')
        if not compat15:
            settings = settings.replace(COMPAT_15, COMPAT_15.replace('w:val="15"', 'w:val="14"'))
        doc = {"compress": compress, "compat": 15 if compat15 else 14, "grid": grid or "none", "lang": lang_ea}
        # 文档缺省东亚语言（docDefaults w:lang/@w:eastAsia）：python-docx 等模板写 en-US。
        styles = styles_xml(sz=default_sz).replace('w:eastAsia="zh-CN"', f'w:eastAsia="{lang_ea}"')
        return {"body": "".join(parts), "final_sect": sect(grid=grid, char_space=0 if grid == "linesAndChars" else None),
                "styles": styles, "settings": settings, "labels": [{**lab, **doc} for lab in labels]}

    return build


def width_doc():
    """引号字宽（有无 eastAsia hint）、“、“”相邻挤压、字符缩放 w、字符间距 spacing、中西文间距。"""
    parts, labels = [], []

    def add(case: str, runs: list[str], sz: int, width_em: float, **extra):
        parts.append(p(runs, jc="both", right=right_indent(sz, width_em), firstLine=0, left=0))
        labels.append({"case": case, "sz": sz, "width_em": width_em, **extra})

    for font, sz in FONTS:
        n = CHARS_PER_LINE[sz]
        for hint in (None, "eastAsia"):
            # 第 1 行：n−4 个汉字 + 两对引号（4 个）；引号全宽时正好 n em，半宽时还能多放 1–2 字。
            body = ideographs(n // 2 - 2)
            quoted = "“" + ideographs(2) + "”"
            text = body + quoted + quoted + ideographs(n)
            run_k = {"eastAsia": font, "latin": "Times New Roman", "sz": sz}
            runs = [with_hint(r(text, **run_k), hint)]
            add(f"quotes hint={hint}", runs, sz, n + 0.2, font=font, hint=hint or "none")
            # “、“”相邻：顿号后接引号；只有引号算东亚标点时两者相邻挤压 0.5em。
            text2 = ideographs(n // 2) + "、“" + ideographs(3) + "”" + ideographs(n)
            runs2 = [with_hint(r(text2, **run_k), hint)]
            add(f"dun+quote hint={hint}", runs2, sz, n + 0.2, font=font, hint=hint or "none")
        for scale in (95, 150):
            add(f"w={scale}", [r(ideographs(3 * n), eastAsia=font, latin="Times New Roman", sz=sz, w=scale)], sz, n + 0.2, font=font, scale=scale)
        for spacing in (20, -10):
            add(f"spacing={spacing}", [r(ideographs(3 * n), eastAsia=font, latin="Times New Roman", sz=sz, spacing=spacing)], sz, n + 0.2,
                font=font, spacing=spacing)
        for i in range(2):
            add(f"mixed#{i}", [r(MIXED_PARAGRAPHS[(i + sz) % len(MIXED_PARAGRAPHS)], eastAsia=font, latin="Times New Roman", sz=sz)], sz,
                n + 0.2, font=font)
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "labels": labels}


def chargrid_doc(char_space: int):
    """字符网格步距：默认字号 10.5pt，正文 10.5 / 12 / 14 / 16pt；看每行字数。"""

    def build():
        parts, labels = [], []
        for font in ("宋体", "仿宋"):
            for sz in (21, 24, 28, 32):
                for snap in (True, False):
                    parts.append(p([r(ideographs(120), eastAsia=font, latin="Times New Roman", sz=sz)], jc="both", firstLine=0, left=0,
                                   snap=None if snap else False))
                    labels.append({"case": "chargrid", "font": font, "sz": sz, "snap": snap, "charSpace": char_space})
        return {"body": "".join(parts), "final_sect": sect(grid="linesAndChars", char_space=char_space), "styles": styles_xml(sz=21),
                "labels": labels}

    return build


def spacing_grid_doc(pitch: int):
    """段前段后与行网格：单倍行距、字号 × 段前 × 段后，量各段首行基线位置。"""

    def build():
        parts, labels = [], []
        for font in ("宋体", "黑体"):
            for sz in (22, 32, 44):
                for before in (0, 100, 200):
                    for after in (0, 100):
                        parts.append(p([r(ideographs(12), eastAsia=font, latin="Times New Roman", sz=sz)], before=before, after=after,
                                       firstLine=0, left=0, jc="left"))
                        labels.append({"case": "spacing-grid", "font": font, "sz": sz, "before": before, "after": after, "pitch": pitch})
        return {"body": "".join(parts), "final_sect": sect(grid="lines", pitch=pitch), "styles": styles_xml(sz=22),
                "labels": labels}

    return build


SAMPLES = {
    "r1_hang_c15_nogrid": ("悬挂/挤压条件：compressPunctuation，compat15，无网格", punct_doc(True, True, None)),
    "r1_hang_c14_nogrid": ("同上，compat14", punct_doc(True, False, None)),
    "r1_hang_c15_lines": ("同上，compat15，行网格 312", punct_doc(True, True, "lines")),
    "r1_hang_c15_chars": ("同上，linesAndChars charSpace 0（只 10.5pt）", punct_doc(True, True, "linesAndChars", 21, (21,))),
    "r1_hang_nc15_nogrid": ("同上，doNotCompress", punct_doc(False, True, None)),
    "r2_widths": ("引号字宽 / 顿号+引号 / w / spacing / 中西文混排", width_doc),
    "r3_chargrid_m849": ("字符网格步距 charSpace −849，正文 10.5–16pt", chargrid_doc(-849)),
    "r3_chargrid_p2048": ("字符网格步距 charSpace +2048", chargrid_doc(2048)),
    "r4_spacing_grid360": ("段前段后 × 行网格 360", spacing_grid_doc(360)),
    "r4_spacing_grid312": ("段前段后 × 行网格 312", spacing_grid_doc(312)),
    "r5_squeeze_c15_both": ("挤压容量 / 各标点悬挂与挤压：compat15 两端对齐", squeeze_doc(True, "both")),
    "r5_squeeze_c14_left": ("同上：compat14 左对齐", squeeze_doc(False, "left")),
    "r6_cap_c15_both": ("挤压容量细测：compat15 两端对齐", capacity_doc(True, "both")),
    "r6_cap_c14_both": ("挤压容量细测：compat14 两端对齐", capacity_doc(False, "both")),
    "r6_cap_c14_left": ("挤压容量细测：compat14 左对齐", capacity_doc(False, "left")),
    "r7_cap_size": ("挤压容量 × 字号 / 每行字数（compat15 两端对齐）", capacity_size_doc),
    "r8_c14_plain": ("compat14 挤压 / 悬挂：只有 compatibilityMode", compat14_doc(False, None)),
    "r8_c14_extra": ("compat14 挤压 / 悬挂：compat 块含另 3 个 compatSetting", compat14_doc(True, None)),
    "r8_c14_lines": ("compat14 挤压 / 悬挂：行网格 312", compat14_doc(False, "lines")),
    "r9_bold_c15": ("加粗与标点挤压：compat15 两端对齐", bold_doc(True)),
    "r9_bold_c14": ("加粗与标点挤压：compat14 两端对齐", bold_doc(False)),
    "r10_bold_pitch": ("加粗字步进（PDF 量）", bold_pitch_doc),
    # B6：三份本机真实文档（compat14、doNotCompress、缺省东亚语言 en-US）里 WPS 不悬挂行尾标点，
    # r1 只有 compat14 + compressPunctuation；把压缩开关与语言拆开测。
    "r11_hang_c14_nc_zh": ("悬挂条件：compat14、doNotCompress、东亚语言 zh-CN", punct_doc(False, False, None)),
    "r11_hang_c14_nc_en": ("悬挂条件：compat14、doNotCompress、东亚语言 en-US", punct_doc(False, False, None, lang_ea="en-US")),
    "r11_hang_c14_cp_en": ("悬挂条件：compat14、compressPunctuation、东亚语言 en-US", punct_doc(True, False, None, lang_ea="en-US")),
    "r11_hang_c15_cp_en": ("悬挂条件：compat15、compressPunctuation、东亚语言 en-US", punct_doc(True, True, None, lang_ea="en-US")),
    "r11_hang_c15_cp_ja": ("悬挂条件：compat15、compressPunctuation、东亚语言 ja-JP", punct_doc(True, True, None, lang_ea="ja-JP")),
    # B6：全语料 WPS 从不在 ASCII 之间的 / 后断行（我方 7 处，w_828635c2 p4 整个 URL 被推到下一行）。
    "r12_ascii_break": ("西文词里 / - // . 后能否断行", ascii_break_doc),
}
