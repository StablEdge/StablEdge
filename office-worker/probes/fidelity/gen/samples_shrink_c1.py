"""样例 y18–y20（第 2 阶段 C1 批）：两端对齐行尾西文词超出可用宽多少还能放进本行（空格压缩、末词超出比例、
混排行的标点挤压与中西文间距）。自然宽按本机字体文件（fontTools）算。

文档骨架（caption / doc）在 samples_tables_c1.py。
"""

from ooxml_body import p, r
from samples_tables_c1 import caption, doc

# ---- y18 两端对齐行尾西文词「超出多少还能放进来」：右缩进扫可用宽 ----
SHRINK_TEXTS = [
    ("many-narrow", "we go to it as we do so on it if we lift", "illicit"),
    ("many-wide", "we go to it as we do so on it if we see", "MAXIMUM"),
    ("one-narrow", "Internationalization", "illicit"),
    ("one-wide", "Internationalization", "MAXIMUM"),
]
SHRINK_LATIN = [("Times New Roman", r"C:\Windows\Fonts\times.ttf"), ("Calibri", r"C:\Windows\Fonts\calibri.ttf")]
SHRINK_FRACTIONS = [round(0.1 + 0.025 * k, 3) for k in range(13)]  # 超出 = 末词宽 × 0.10 … 0.40


def _latin_width(path: str, size_pt: float, text: str) -> float:
    from fontTools.ttLib import TTFont  # 只有生成 y18 时需要（按本机字体文件算自然宽）

    font = TTFont(path)
    upm, cmap, hmtx = font["head"].unitsPerEm, font.getBestCmap(), font["hmtx"]
    return sum(hmtx[cmap[ord(c)]][0] for c in text) * size_pt / upm


def space_shrink_doc():
    parts = []
    for latin, path in SHRINK_LATIN:
        for sz in (21, 32):
            for name, head, last in SHRINK_TEXTS:
                line = f"{head} {last}"
                natural = _latin_width(path, sz / 2, line)
                word = _latin_width(path, sz / 2, last)
                for jc in ("both", "left"):
                    parts.append(caption(f"{name} {jc} {latin}{sz} 自然宽 {natural:.2f} 末词 {word:.2f}"))
                    for f in SHRINK_FRACTIONS:
                        avail = natural - f * word
                        right = round(8306 - avail * 20)
                        parts.append(p([r(f"{line} end.", latin=latin, eastAsia="宋体", sz=sz)], jc=jc, firstLine=0, left=0, right=right))
    return doc(parts)


# ---- y19 细扫：每空格压缩上限（相对空格宽 r）与末词超出比例 f；加 Courier New（空格 0.6em）区分 em / 空格宽口径 ----
SHRINK_LATIN2 = SHRINK_LATIN + [("Courier New", r"C:\Windows\Fonts\cour.ttf")]
SHRINK_HEAD = "we go to it as we do so on it if we see"  # 末词前 12 个空格，加末词前空格共 13 个
SPACE_RATIOS = [round(0.15 + 0.01 * k, 3) for k in range(26)]  # 每空格压缩 = 空格宽 × 0.15 … 0.40
WORD_FRACTIONS = [round(0.3 + 0.02 * k, 3) for k in range(16)]  # 超出 = 末词宽 × 0.30 … 0.60


def space_shrink_fine_doc():
    parts = []
    for latin, path in SHRINK_LATIN2:
        for sz in (21, 32):
            size = sz / 2
            space = _latin_width(path, size, " ")
            for kind, last, steps in (("ratio", "MAXIMIZATION", SPACE_RATIOS), ("word", "of", WORD_FRACTIONS)):
                line = f"{SHRINK_HEAD} {last}"
                natural = _latin_width(path, size, line)
                word = _latin_width(path, size, last)
                spaces = line.count(" ")
                parts.append(caption(f"{kind} {latin}{sz} 自然宽 {natural:.2f} 末词 {word:.2f} 空格 {space:.3f}×{spaces}"))
                for v in steps:
                    over = v * space * spaces if kind == "ratio" else v * word
                    right = round(8306 - (natural - over) * 20)
                    parts.append(p([r(f"{line} end.", latin=latin, eastAsia="宋体", sz=sz)], jc="both", firstLine=0, left=0, right=right))
    return doc(parts)


# ---- y20 混排行尾西文词：标点挤压与中西文间距能不能把放不下的整词拉回本行 ----
# 本行 = 汉字串与短西文交替 + 末词 PostgreSQL（前面是汉字）；k = 本行全角逗号数，g = 本行中西文间距个数（含末词前）。
MIXED_FONTS = [("Times New Roman", r"C:\Windows\Fonts\times.ttf", "宋体"),
               ("Calibri", r"C:\Windows\Fonts\calibri.ttf", "等线")]
MIXED_VARIANTS = [
    ("k2g1", 2, 1, [("c", "本季度营业收入为一亿元，同比增长百分之十，项目采用")]),
    ("k0g5", 0, 5, [("c", "本季度营业收入为"), ("l", "AB"), ("c", "亿元同比增长"), ("l", "CD"), ("c", "项目采用")]),
    ("k2g5", 2, 5, [("c", "本季度营业收入为"), ("l", "AB"), ("c", "亿元，同比增长"), ("l", "CD"), ("c", "项目，采用")]),
    ("k1g3", 1, 3, [("c", "本季度营业收入为"), ("l", "AB"), ("c", "亿元，同比增长百分之十项目采用")]),
]
MIXED_WORD = "PostgreSQL"
MIXED_FRACTIONS = [round(0.1 * k, 2) for k in range(1, 13)]  # 超出 = 容量（k·0.5em + g·0.25em）× 0.1 … 1.2


def mixed_shrink_doc():
    parts = []
    for latin, path, east in MIXED_FONTS:
        for sz in (21, 32):
            size = sz / 2
            for name, k, g, pieces in MIXED_VARIANTS:
                cjk = sum(len(t) for kind, t in pieces if kind == "c")
                lat = sum(_latin_width(path, size, t) for kind, t in pieces if kind == "l")
                word = _latin_width(path, size, MIXED_WORD)
                natural = cjk * size + lat + word + g * 0.25 * size
                cap = k * 0.5 * size + g * 0.25 * size
                text = "".join(t for _, t in pieces) + MIXED_WORD + " 部署完成。"
                parts.append(caption(f"{name} {latin}+{east}{sz} 自然宽 {natural:.2f} 末词 {word:.2f} 容量 {cap:.2f}"))
                for f in MIXED_FRACTIONS:
                    right = round(8306 - (natural - f * cap) * 20)
                    parts.append(p([r(text, latin=latin, eastAsia=east, sz=sz)], jc="both", firstLine=0, left=0, right=right))
    return doc(parts)


SAMPLES = {
    "y18_space_shrink": ("行尾西文词超出可用宽多少仍放进本行：多 / 一个空格 × 窄 / 宽末词 × 两端 / 左对齐，右缩进扫超出 = 末词宽 × 0.10–0.40", space_shrink_doc),
    "y19_space_shrink_fine": ("细扫：每空格压缩 = 空格宽 × 0.15–0.40（13 个空格、长末词）与超出 = 末词宽 × 0.30–0.60（末词 of），TNR / Calibri / Courier New × 10.5 / 16pt，两端对齐", space_shrink_fine_doc),
    "y20_mixed_shrink": ("混排行尾西文词：本行 k 个全角逗号 × g 个中西文间距（k2g1 / k0g5 / k2g5 / k1g3），超出 = 容量 × 0.1–1.2，TNR+宋体 / Calibri+等线 × 10.5 / 16pt，两端对齐", mixed_shrink_doc),
}
