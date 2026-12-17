"""样例 y50：字符缩放（w:w）下每个字占多宽。

- y50_scale_plain：只有缩放。每个 字体 × 字号 × 缩放 排 4 段，行宽依次多出约四分之一个缩放后的字宽；
  由各段首行字数反推每字步进（行宽 ÷ (字数 + 1) < 步进 ≤ 行宽 ÷ 字数，4 段取交集）。
- y50_scale_spacing：缩放 + 字符间距（w:spacing）。看间距跟不跟着缩放。
- y50_scale_grid：字符网格（linesAndChars，charSpace 6144 = 每字 +1.5pt）里的缩放字；100% 作对照。
- y50_scale_mixed：带标点、中西文混排的正文段落两端对齐（挤压 / 悬挂 / 中西文间距是否随缩放变）；
  以及大字号标题 + 固定行距（缩放后一行放得下、不缩放要两行）。
- y51_scale_latin：半角数字的缩放（西文字体 Times New Roman / Calibri / 微软雅黑 × 两个字号 × 65 / 80 / 150）。
  数字串中间没有空格，整段是一个放不下的词，逐字折行；行宽每段多出约四分之一个缩放后的数字宽。

全部左对齐（mixed 除外）、无首行缩进；文字用 ideographs（纯汉字，没有可挤的标点）。
本模块排在 gen_samples.MODULES 最后：ideographs 的取字序列是全局的，排前面会改掉其他样例的正文。
"""

from corpus import cn, mixed
from ooxml_body import p, r
from ooxml_package import sect, styles_xml
from sample_base import CHARS_PER_LINE, TEXT_WIDTH_TW, ideographs, right_indent

LATIN = "Times New Roman"
SCALE_FONTS = ("宋体", "微软雅黑")
SCALE_SIZES = (21, 32)
SCALES = (65, 80, 150)
SPACING_SCALES = (65, 150)
SPACINGS = (20, -10)
GRID_SCALES = (100, 65, 150)
GRID_CHAR_SPACE = 6144
WIDTH_STEPS = 4
WIDTH_STEP_EM = 0.26
WIDTH_OFFSET_EM = 0.13
TITLE_CASES = ((94, 13, 1000), (64, 19, 700))
LATIN_FONTS = ("Times New Roman", "Calibri", "微软雅黑")
DIGITS = "1234567890"
DIGIT_EM = 0.5


def _digits(count: int) -> str:
    return (DIGITS * (count // len(DIGITS) + 1))[:count]


def _sweep(parts: list, labels: list, kind: str, font: str, sz: int, scale: int, latin: str = LATIN,
           unit_em: float = 1.0, **run_k):
    """unit_em：一个字大约占多少 em（汉字 1、半角数字 0.5），行宽的扫描步长和正文长度按它折算。"""
    n = CHARS_PER_LINE[sz]
    factor = scale / 100 * unit_em
    for step in range(WIDTH_STEPS):
        width_em = n + (WIDTH_OFFSET_EM + step * WIDTH_STEP_EM) * factor
        count = round(2.5 * n / factor)
        text = ideographs(count) if unit_em == 1.0 else _digits(count)
        run = r(text, eastAsia=font, latin=latin, sz=sz, w=scale if scale != 100 else None, **run_k)
        parts.append(p([run], jc="left", right=right_indent(sz, width_em), firstLine=0, left=0))
        labels.append({"kind": kind, "font": font if unit_em == 1.0 else latin, "sz": sz, "scale": scale,
                       "widthPt": round(width_em * sz / 2, 3), "spacing": run_k.get("spacing", 0)})


def plain_doc():
    parts, labels = [], []
    for font in SCALE_FONTS:
        for sz in SCALE_SIZES:
            for scale in SCALES:
                _sweep(parts, labels, "plain", font, sz, scale)
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "labels": labels}


def spacing_doc():
    parts, labels = [], []
    for font in SCALE_FONTS:
        for sz in SCALE_SIZES:
            for scale in SPACING_SCALES:
                for spacing in SPACINGS:
                    _sweep(parts, labels, "spacing", font, sz, scale, spacing=spacing)
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "labels": labels}


def grid_doc():
    parts, labels = [], []
    for font in SCALE_FONTS:
        for sz in SCALE_SIZES:
            for scale in GRID_SCALES:
                _sweep(parts, labels, "grid", font, sz, scale)
    return {"body": "".join(parts), "final_sect": sect(grid="linesAndChars", char_space=GRID_CHAR_SPACE),
            "styles": styles_xml(sz=21), "labels": labels}


def mixed_doc():
    parts, labels = [], []
    index = 0
    for font in SCALE_FONTS:
        for sz in SCALE_SIZES:
            for scale in SCALES:
                for kind, text in (("cn", cn(index)), ("mixed", mixed(index))):
                    parts.append(p([r(text, eastAsia=font, latin=LATIN, sz=sz, w=scale)], jc="both", firstLine=0, left=0))
                    labels.append({"kind": kind, "font": font, "sz": sz, "scale": scale})
                index += 1
    # 大字号标题：缩放 65% 后一行放得下（不缩放要两行）；固定行距；第二段另带字符间距 −4。
    for font in SCALE_FONTS:
        for sz, count, line in TITLE_CASES:
            assert count * sz * 10 * 0.65 < TEXT_WIDTH_TW < count * sz * 10
            for spacing in (None, -4):
                run = r(ideographs(count), eastAsia=font, latin=LATIN, sz=sz, w=65, spacing=spacing)
                parts.append(p([run], jc="center", firstLine=0, left=0, line=line, lineRule="exact"))
                labels.append({"kind": "title", "font": font, "sz": sz, "scale": 65, "spacing": spacing or 0})
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "labels": labels}


def latin_doc():
    parts, labels = [], []
    for latin in LATIN_FONTS:
        for sz in SCALE_SIZES:
            for scale in SCALES:
                _sweep(parts, labels, "latin", "宋体", sz, scale, latin=latin, unit_em=DIGIT_EM)
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "labels": labels}


SAMPLES = {
    "y50_scale_plain": ("字符缩放 w:w 65 / 80 / 150：每字步进（行宽扫描）", plain_doc),
    "y50_scale_spacing": ("字符缩放 + 字符间距：间距跟不跟着缩放", spacing_doc),
    "y50_scale_grid": ("字符网格（每字 +1.5pt）里的缩放字", grid_doc),
    "y50_scale_mixed": ("字符缩放的正文段落（标点 / 中西文混排）与大字号标题", mixed_doc),
    "y51_scale_latin": ("字符缩放的半角数字：每字步进（行宽扫描）", latin_doc),
}
