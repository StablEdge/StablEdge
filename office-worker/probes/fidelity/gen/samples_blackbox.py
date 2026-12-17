"""缺字体行高黑盒样例 bb*：只看 WPS 的排版输出，量每种（本机没装的）字体的单倍行距。

每种候选字体 × 12 / 16pt × 四种段落：纯中文行、纯西文行（西文槽位也设成该字体）、中西混排行、
连续 4 个空段（段落标记用该字体）；无行网格、单倍行距、段前段后 0，正文段每段至少 5 行，
段内相邻行顶之差即该字体该字号的行距。每份文档另带对照：两个肯定不存在的字体名
（中文名 / 西文名各一）与一个已安装字体（宋体）。候选名单只来自语料里实际请求的字体与公文常用字体常识。
"""

from corpus import cn, mixed
from ooxml_body import p, r
from ooxml_package import sect, styles_xml

STYLES = styles_xml(sz=24)
SIZES_HPT = (24, 32)
EMPTY_PARAS = 4
CONTROLS = ["不存在的字体乙", "NoSuchFont Blackbox", "宋体"]
CANDIDATES = [
    # 语料里出现且可能没装的
    "方正仿宋_GBK", "方正小标宋简体", "方正黑体_GBK", "方正小标宋_GBK", "方正楷体_GBK", "方正仿宋简体", "华文中宋",
    "长城小标宋体", "仿宋_GB2312", "楷体_GB2312",
    # 方正
    "方正书宋_GBK", "方正大标宋_GBK", "方正黑体简体", "方正楷体简体", "方正书宋简体", "方正大标宋简体", "方正大黑简体",
    "方正姚体", "方正舒体",
    # 华文
    "华文仿宋", "华文楷体", "华文宋体", "华文细黑", "华文黑体", "华文新魏", "华文行楷", "华文隶书",
    # 其他
    "STSong", "STHeiti", "STKaiti", "STFangsong", "PingFang SC", "Songti SC", "Heiti SC", "Hiragino Sans GB",
    "Source Han Sans SC", "Source Han Serif SC", "Noto Sans CJK SC", "Noto Serif CJK SC", "思源黑体", "思源宋体",
    "幼圆", "隶书", "新宋体",
]
PER_DOC = 9
LATIN_TEXT = (
    "The annual work plan sets out the main tasks for the coming year. Each department shall review its progress "
    "every month, report the results to the general office before the twenty-fifth day, and explain any delay in "
    "writing. The committee will check the reports, publish a short summary, and follow up on open issues at the "
    "next regular meeting. All staff are expected to keep accurate records, protect confidential information, and "
    "complete the required training on time. Projects that fall behind schedule must submit a recovery plan with "
    "clear milestones, named owners and a realistic budget, so that the overall targets for the year can be met."
)


def _mark(font: str, sz: int) -> str:
    return f'<w:rFonts w:ascii="{font}" w:hAnsi="{font}" w:eastAsia="{font}"/><w:sz w:val="{sz}"/><w:szCs w:val="{sz}"/>'


def _font_cases(font: str, seed: int) -> list[tuple[dict, str]]:
    cases = []
    for sz in SIZES_HPT:
        texts = {
            "cjk": cn(seed) + cn(seed + 1) + cn(seed + 2),
            "latin": LATIN_TEXT,
            "mixed": mixed(seed) + mixed(seed + 1) + mixed(seed + 2),
        }
        for kind, text in texts.items():
            label = {"case": f"{font} {sz // 2}pt {kind}", "font": font, "sizePt": sz / 2, "kind": kind}
            cases.append((label, p([r(text, eastAsia=font, latin=font, sz=sz)], mark=_mark(font, sz))))
        for i in range(EMPTY_PARAS):
            label = {"case": f"{font} {sz // 2}pt empty#{i}", "font": font, "sizePt": sz / 2, "kind": "empty"}
            cases.append((label, p(mark=_mark(font, sz))))
    return cases


def blackbox_doc(fonts: list[str]):
    def build():
        parts, labels = [], []
        for seed, font in enumerate(fonts + CONTROLS):
            for label, xml in _font_cases(font, seed):
                parts.append(xml)
                labels.append(label)
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": STYLES, "labels": labels}

    return build


_CHUNKS = [CANDIDATES[i : i + PER_DOC] for i in range(0, len(CANDIDATES), PER_DOC)]
SAMPLES = {
    f"bb{i + 1}_missing_font_metrics": (f"缺字体行高黑盒 {i + 1}/{len(_CHUNKS)}：{'、'.join(chunk)} + 对照", blackbox_doc(chunk))
    for i, chunk in enumerate(_CHUNKS)
}
