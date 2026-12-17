"""样例 y40（第 2 阶段 C1 批返工）：非固定行距的行「放不放得下本页」看的是行的哪条底边。

每个用例占一页：页首一个固定行距的占位段（高 H），后面跟一段 5 行正文。H 按 0.5pt 一档扫：
让第 3 行「从行顶往下 f」的位置恰好落在页底附近，f 从字形底（内容区底）上方 1pt 扫到自然行盒底下方 1pt。
第 3 行留在本页 ⇔ WPS 计入的底 ≤ f，由此把这条底边夹到 0.5pt 以内：
- 字形底：行内文字内容区（ascent + descent）的底；
- 自然行盒底：单倍、不吸附网格的行盒（内容区 × 1.3，上下均分）的底；
- 整行行盒底：多倍 / 网格 / 最小值撑高之后的行盒的底。
行距：单倍 / 1.5 倍 / 最小值 30pt；文档：无网格 / 行网格 15.6pt。字体 × 字号：宋体、微软雅黑 × 10.5 / 14pt
（16pt 见 k_* 矩阵）。扫的范围按本机字体文件的 winAscent / winDescent 估，只决定扫哪一段，结论以量到的基线为准。

本模块排在 gen_samples.MODULES 最后：ideographs 的取字序列是全局的，排前面会改掉其他样例的正文。
"""

import math

from ooxml_body import p, r
from ooxml_package import sect, styles_xml
from sample_base import ideographs, right_indent

BODY_PT = (16838 - 2880) / 20  # A4、上下边距 1440：正文高 697.9pt
GRID_PT = 15.6
STEP_PT = 0.5
LATIN = "Times New Roman"
FIT_FONTS = [("宋体", r"C:\Windows\Fonts\simsun.ttc"), ("微软雅黑", r"C:\Windows\Fonts\msyh.ttc")]
FIT_SIZES = (21, 28)
CHARS = {21: 30, 28: 20}
AT_LEAST_PT = 30.0
SPACINGS = {
    "single": {},
    "m15": {"line": 360, "lineRule": "auto"},
    "atLeast30": {"line": int(AT_LEAST_PT * 20), "lineRule": "atLeast"},
}
GRID_SPACINGS = ("single", "m15")


def _content_height(path: str, size_pt: float) -> float:
    from fontTools.ttLib import TTFont  # 只有生成 y40 时需要（按本机字体文件估内容区高）

    font = TTFont(path, fontNumber=0)
    os2 = font["OS/2"]
    return (os2.usWinAscent + os2.usWinDescent) * size_pt / font["head"].unitsPerEm


def _geometry(spacing: str, glyph: float, grid: str | None) -> tuple[float, float, float]:
    """(行距, 字形底, 自然行盒底)：后两个从行顶量起，按现行规则估。"""
    natural = glyph * 1.3
    if grid:
        snapped = GRID_PT * math.ceil(natural / GRID_PT - 1e-6)
        pitch = snapped if spacing == "single" else GRID_PT * max(1.5, math.ceil(natural / GRID_PT - 1e-6))
        return pitch, pitch / 2 + glyph / 2, pitch / 2 + natural / 2
    if spacing == "atLeast30":
        pitch = max(AT_LEAST_PT, natural)
        return pitch, pitch - (natural - glyph) / 2, pitch
    pitch = natural * (1.5 if spacing == "m15" else 1)
    return pitch, natural - (natural - glyph) / 2, natural


def fit_doc(grid: str | None):
    def build():
        parts, labels = [], []
        for font, path in FIT_FONTS:
            for sz in FIT_SIZES:
                glyph = _content_height(path, sz / 2)
                for spacing in GRID_SPACINGS if grid else SPACINGS:
                    pitch, glyph_bottom, natural_bottom = _geometry(spacing, glyph, grid)
                    steps = math.ceil((natural_bottom - glyph_bottom + 2) / STEP_PT)
                    for j in range(steps + 1):
                        f = glyph_bottom - 1 + j * STEP_PT
                        spacer = round((BODY_PT - 2 * pitch - f) * 20)
                        tag = f"{spacing} {font}{sz} f={f:.2f}"
                        parts.append(p([r(tag)], jc="left", left=0, firstLine=0, pageBreakBefore=bool(parts),
                                       line=spacer, lineRule="exact"))
                        labels.append({"role": "spacer", "spacerPt": spacer / 20})
                        parts.append(p([r(ideographs(CHARS[sz] * 5), eastAsia=font, latin=LATIN, sz=sz)], jc="left",
                                       left=0, firstLine=0, right=right_indent(sz, CHARS[sz] + 0.3), **SPACINGS[spacing]))
                        labels.append({"role": "fit", "spacing": spacing, "font": font, "sz": sz, "f": round(f, 2),
                                       "pitch": round(pitch, 2), "glyphBottom": round(glyph_bottom, 2),
                                       "naturalBottom": round(natural_bottom, 2), "grid": grid})
        return {"body": "".join(parts), "final_sect": sect(grid=grid), "styles": styles_xml(sz=21), "labels": labels}

    return build


# ---- y41 单倍无网格的自然行高精确值：每段 24 行（w:br 换行），同页连续行的基线差除以行数，精度约 0.01pt ----
PITCH_CJK = ("宋体", "仿宋", "黑体", "楷体", "微软雅黑", "等线")
PITCH_LATIN = ("Times New Roman", "Arial", "Calibri", "Cambria")
PITCH_SIZES = (18, 21, 24, 28, 30, 32, 36, 44)
PITCH_LINES = 24


def natural_pitch_doc():
    parts, labels = [], []
    for script, fonts in (("cjk", PITCH_CJK), ("latin", PITCH_LATIN)):
        for font in fonts:
            for sz in PITCH_SIZES:
                if script == "cjk":
                    text = "\n".join(ideographs(3) for _ in range(PITCH_LINES))
                    run = r(text, eastAsia=font, latin=LATIN, sz=sz)
                else:
                    text = "\n".join(f"Abgjpqy {font} {sz} {k}" for k in range(PITCH_LINES))
                    run = r(text, eastAsia="宋体", latin=font, sz=sz)
                parts.append(p([run], jc="left", left=0, firstLine=0))
                labels.append({"script": script, "font": font, "sz": sz})
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "labels": labels}


# y41 排在 y40 后面：ideographs 的取字序列是全局的，排前面会改掉 y40 的正文。
SAMPLES = {
    "y40_fit_nogrid": ("非固定行距的行放不放得下本页（字形底 / 自然行盒底 / 整行行盒底）：无网格", fit_doc(None)),
    "y40_fit_lines": ("非固定行距的行放不放得下本页（字形底 / 自然行盒底 / 整行行盒底）：行网格 15.6pt", fit_doc("lines")),
    "y41_natural_pitch": ("单倍无网格的自然行高精确值：东亚 6 字体、西文 4 字体 × 8 字号，每段 24 行", natural_pitch_doc),
}
