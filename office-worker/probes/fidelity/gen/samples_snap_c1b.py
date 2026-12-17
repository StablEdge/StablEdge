"""样例 y32（第 2 阶段 C1 批返工，接 samples_space_c1b.py）：带点阵字号的字体在浏览器取整步进的字号上 WPS 按设计宽度
还是整像素排；写了 / 没写 hint=eastAsia 时，全角区间之外的符号落在西文字体还是东亚字体上。
"""

from ooxml_body import p, r
from ooxml_package import sect, styles_xml
from sample_base import ideographs, with_hint
from samples_latin_c1b import SIZES, _doc, _right
from samples_punct_c1 import _settings
from samples_space_c1b import SPACE_FILL, SPACE_FONTS

# ---- y32：字体带点阵字号时浏览器把步进取整到整像素（宋体 11pt 一个字 15px，设计宽度 14.667px），WPS 按哪个排 ----
# 起因：一份私人文档里宋体 11pt 的单元格段落，WPS 一行 29 字（挤一个顿号），我方按 15px 一个字只排 28 字。
# 字号（半磅）里 21 / 24 是对照（10.5pt = 14px、12pt = 16px，取整前后一样）。
SNAP_CJK = (("宋体", (19, 20, 21, 22, 23, 25, 26)), ("新宋体", (19, 20, 21, 22, 23, 25, 26)))
SNAP_LATIN = (("Cambria", (20, 22, 23, 24, 26)), ("宋体", (20, 22, 23, 24, 26)))
SNAP_BOLD_SIZES = (20, 22)
SNAP_AVAILS = (251.3, 283.7, 312.1, 344.9, 371.5, 402.3)
SNAP_FILL = 100
SNAP_WORD_COUNT = 60
SNAP_WORD_POOL = ("we go to it as do so on if see the map and run by an old oak for day or two in may his her our "
                  "red tin cup was set near him with ten new pens but not one of them").split()


def _snap_words(seed: int) -> str:
    """固定种子的伪随机短词（每段文字互不相同：WPS 测量按文字哈希对段）。"""
    out, state = [], seed * 2654435761 % (1 << 31) or 1
    for _ in range(SNAP_WORD_COUNT):
        state = (state * 1103515245 + 12345) % (1 << 31)
        out.append(SNAP_WORD_POOL[(state >> 8) % len(SNAP_WORD_POOL)])
    return " ".join(out)


def snap_advance_doc():
    """每段左对齐、compat15（左对齐不挤不悬挂）、run 上 kern=0：汉字段 100 个汉字，西文段 60 个短词，右缩进扫 6 档可用宽。
    逐行断点直接比：按整像素步进排和按设计宽度排，一行差 0.3px × 字数，两三行内必然错开。"""
    def build():
        parts, labels = [], []

        def add(case: str, font: str, sz: int, avail: float, text: str, **k):
            parts.append(p([r(text, latin=font, eastAsia=font, sz=sz, kern=0, **k)], jc="left", firstLine=0, left=0,
                           right=_right(avail)))
            labels.append({"kind": "snap", "case": case, "font": font, "sz": sz, "avail": avail})

        for font, sizes in SNAP_CJK:
            for sz in sizes:
                for avail in SNAP_AVAILS:
                    add("cjk", font, sz, avail, ideographs(SNAP_FILL))
        for sz in SNAP_BOLD_SIZES:
            for avail in SNAP_AVAILS:
                add("cjk-bold", "宋体", sz, avail, ideographs(SNAP_FILL), b=True)
        seed = 0
        for font, sizes in SNAP_LATIN:
            for sz in sizes:
                for avail in SNAP_AVAILS:
                    seed += 1
                    add("latin", font, sz, avail, _snap_words(seed))
        return _doc(parts, labels, False)

    return build


# ---- y32：写了 / 没写 hint=eastAsia 时，全角区间之外的符号落在西文字体还是东亚字体上 ----
# 起因：同一份私人文档里「≥」所在 run 写了 hint=eastAsia、西文字体 Calibri，WPS 的行宽与「≥ 按东亚字体 1em」吻合。
HINT_CHARS = "≥≤≠≈∞∑√∶±÷Ⅰⅱ€αΩāǎéˇ⌒℃①※→"
HINT_REPEAT = 20


# 第二轮：第一轮里 ā 写 hint 后换了字体、ǎ é 没换，按区段各取几个字把边界测清；重复 40 次（分辨率 0.025em，
# 分得开 Calibri 0.479em 与黑体 0.5em）。
HINT2_CHARS = ("àáèêìíòóùúüñç"  # 拉丁-1 字母
               "āēěīńňōūœłč"  # 拉丁扩展-A
               "ǎǐǒǔǖǘǚǜƒ"  # 拉丁扩展-B
               "ɑɡ"  # 国际音标
               "ˉˊˋ˙"  # 占位修饰符
               "βπμΔяЖ"  # 希腊、西里尔
               "£©µ"  # 拉丁-1 里没列为歧义的符号
               "⁰₁⅓ⅰ℅™↑"  # 上下标、数字形式、类字母符号、箭头
               "∈∩∥∠⊙∵"  # 数学运算符
               "●★")  # U+2460 以上（不写 hint 也归东亚的假设）
HINT2_REPEAT = 40


def hint_slot_doc(chars: str = HINT_CHARS, repeat: int = HINT_REPEAT):
    """每段 = 同一个符号 × repeat + 60 个汉字，同一个 run，左对齐、compat15、kern=0。第 1 行排下几个汉字 → 这些符号的总宽
    → 每个符号的宽度（em，分辨率 1 / repeat em），与西文字体 / 东亚字体里这个字的步进比。"""
    def build():
        parts, labels = [], []
        for latin, _path, ea in SPACE_FONTS:
            for sz in SIZES:
                for ch in chars:
                    for hint in (False, True):
                        run = r(ch * repeat + ideographs(SPACE_FILL), latin=latin, eastAsia=ea, sz=sz, kern=0)
                        parts.append(p([with_hint(run, "eastAsia") if hint else run], jc="left", firstLine=0, left=0))
                        labels.append({"kind": "hintslot", "ch": ch, "code": f"U+{ord(ch):04X}", "hint": hint,
                                       "font": latin, "ea": ea, "sz": sz, "repeat": repeat})
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21),
                "settings": _settings("", 15, True), "labels": labels}

    return build


SAMPLES = {
    "y32_snap_advance": ("带点阵字号的字体（宋体 / 新宋体 / Cambria）在浏览器取整步进的字号上 WPS 按设计宽度还是整像素排："
                         "9.5–13pt × 6 档可用宽，汉字 / 粗体汉字 / 西文", snap_advance_doc()),
    "y32_hint_slot": ("全角区间外的符号（数学运算符、罗马数字、希腊字母、带调拉丁字母等）写 / 不写 hint=eastAsia 时取哪个字体："
                      "TNR+宋体 / Calibri+黑体 × 10.5 / 16pt", hint_slot_doc()),
    "y32_hint_slot2": ("同上第二轮：拉丁-1 / 扩展-A / 扩展-B 带调字母、音标、修饰符、希腊西里尔、上下标、数字形式、数学运算符各取几个，"
                       "重复 40 次", hint_slot_doc(HINT2_CHARS, HINT2_REPEAT)),
}
