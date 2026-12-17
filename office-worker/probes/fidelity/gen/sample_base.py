"""样例脚本的公用部分：取字 ideographs()（全局种子，按 gen_samples.MODULES 的顺序依次取）、右缩进、常用字体字号组。

右缩进 right_indent：把第 1 行可用宽度卡成“N 个字 + 零头”。
"""

import re

from corpus import CN_PARAGRAPHS

TEXT_WIDTH_TW = 11906 - 1800 - 1800  # sect() 缺省 A4 + 左右 1800
POOL = re.sub(r"[^\u4e00-\u9fff]", "", "".join(CN_PARAGRAPHS))
FONTS = [("宋体", 21), ("仿宋", 32), ("宋体", 32), ("仿宋", 21)]
CHARS_PER_LINE = {21: 30, 32: 20}
SLACKS = (0.3, 0.6)
COMPAT_15 = '<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/>'
_seed = [12345]


def ideographs(n: int) -> str:
    """伪随机取 n 个汉字（固定种子，可复现；保证段落文字互不相同，WPS 测量按文字哈希对段）。"""
    out = []
    for _ in range(n):
        _seed[0] = (_seed[0] * 1103515245 + 12345) % (1 << 31)
        out.append(POOL[(_seed[0] >> 8) % len(POOL)])
    return "".join(out)


def with_hint(run_xml: str, hint: str | None) -> str:
    return run_xml if hint is None else run_xml.replace("<w:rFonts", f'<w:rFonts w:hint="{hint}"', 1)


def right_indent(size_hpt: int, width_em: float) -> int:
    return round(TEXT_WIDTH_TW - width_em * size_hpt * 10)


CAP_PUNCT = "，。、；"
