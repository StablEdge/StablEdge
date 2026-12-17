"""样例 y42（第 2 阶段 C1 批）：自然行高只比整数格高一点点时，WPS 占几格。

行网格文档里单倍行距的行高 = 格距 × ceil(自然行高 / 格距)。旧代码在 ceil 里留了 2% 的容差（自然行高超出整格
不到 2% 仍算 1 格），来历不明；真实文档里有一例超出 1.9% 而 WPS 占 2 格。本组把超出量从 0.2% 扫到 1.7%：
每份文档一个格距（按「目标字体 × 字号的自然行高 ÷ (1 + 超出量)」取整到 twip），正文是 2 字体 × 2 字号各一段、
每段 5 行（w:br 换行），量同页相邻行的间距 ÷ 格距就是所占格数。非目标段同时给出离整格较远的对照点。
自然行高按现行规则估（字体文件的 (winAscent + winDescent) × 1.3 在设计单位上向下取整，见 y41），只用来选格距；
结论以量到的行距为准。

本模块排在 gen_samples.MODULES 最后：ideographs 的取字序列是全局的，排前面会改掉其他样例的正文。
"""

import math

from ooxml_body import p, r
from ooxml_package import sect, styles_xml
from sample_base import ideographs

LATIN = "Times New Roman"
EDGE_FONTS = [("宋体", r"C:\Windows\Fonts\simsun.ttc"), ("微软雅黑", r"C:\Windows\Fonts\msyh.ttc")]
EDGE_SIZES = (21, 28)
EDGE_OVERS = (0.002, 0.006, 0.011, 0.017)
EDGE_LINES = 5


def _natural_twips(path: str, sz: int) -> float:
    from fontTools.ttLib import TTFont  # 只有生成 y42 时需要（按本机字体文件估自然行高）

    font = TTFont(path, fontNumber=0)
    os2 = font["OS/2"]
    units = math.floor((os2.usWinAscent + os2.usWinDescent) * 1.3 + 1e-6)
    return units / font["head"].unitsPerEm * sz * 10


def edge_doc(font_index: int, sz: int, over: float):
    def build():
        target = _natural_twips(EDGE_FONTS[font_index][1], sz)
        pitch = round(target / (1 + over))
        parts, labels = [], []
        for font, path in EDGE_FONTS:
            for size in EDGE_SIZES:
                natural = _natural_twips(path, size)
                text = "\n".join(ideographs(3) for _ in range(EDGE_LINES))
                parts.append(p([r(text, eastAsia=font, latin=LATIN, sz=size)], jc="left", left=0, firstLine=0))
                labels.append({"font": font, "sz": size, "pitchPt": pitch / 20, "naturalPt": round(natural / 20, 4),
                               "ratio": round(natural / pitch, 5),
                               "target": font == EDGE_FONTS[font_index][0] and size == sz})
        return {"body": "".join(parts), "final_sect": sect(grid="lines", pitch=pitch), "styles": styles_xml(sz=21),
                "labels": labels}

    return build


SAMPLES = {
    f"y42_gridedge_{'ab'[i]}{sz}_{k}": (
        f"自然行高略高于整数格时占几格：{EDGE_FONTS[i][0]} {sz / 2:g}pt 超出约 {over * 100:.1f}%",
        edge_doc(i, sz, over),
    )
    for i in range(len(EDGE_FONTS))
    for sz in EDGE_SIZES
    for k, over in enumerate(EDGE_OVERS)
}
