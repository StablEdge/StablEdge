"""样例 y39（第 2 阶段 C1 批返工）：一段里混排不同字号 / 字体时，各行的行高与基线位置。

每段约 4 行、左对齐、行宽 n + 0.3 个字；除指定的那一小段外都是同一字体字号。量每行基线 y：
哪一行变高、变高多少、同一行里小字的基线落在哪。
kind：
- cjk     第 2 行中间 2 个大字（同字体）
- other   第 2 行中间 2 个大字（另一款东亚字体）
- latin   第 2 行中间大字号西文「Abg」（Times New Roman）
- space   第 2 行中间 2 个大字号半角空格
- small   第 2 行中间 2 个小字（对照：不应变高）
- mark    只有段落标记是大字号（末行是否变高）
- cross   大字从第 2 行行尾排到第 3 行行首
- first   段首 2 个大字
- near    第 2 行中间略大一号的西文「Abg」（行高取各字体自然高的最大值，还是上半 / 下半分别取最大再相加）
- latinline  同一个 run 里夹一长串同字号西文，中间至少有一行整行是西文（整行西文的行高）
- latinrun   同上，西文单独一个 run
行距：单倍 / 1.5 倍 / 最小值 24pt / 固定值 20pt；文档：无网格 / 行网格 15.6pt。
y39_talign_*：w:textAlignment 不写 / auto / baseline / center / top / bottom × cjk / latin × 单倍 / 1.5 倍。

本模块排在 gen_samples.MODULES 最后：ideographs 的取字序列是全局的，排前面会改掉其他样例的正文。
"""

from ooxml_body import p, r
from ooxml_package import sect, styles_xml
from sample_base import CHARS_PER_LINE, FONTS, ideographs, right_indent

BIG = {21: 36, 32: 52}
NEAR = {21: 24, 32: 36}
SMALL = {21: 12, 32: 18}
OTHER = {"宋体": "微软雅黑", "仿宋": "黑体"}
LATIN = "Times New Roman"
KINDS = ("cjk", "other", "latin", "space", "small", "mark", "cross", "first", "near", "latinline", "latinrun")
SPACINGS = {
    "single": {},
    "m15": {"line": 360, "lineRule": "auto"},
    "atLeast24": {"line": 480, "lineRule": "atLeast"},
    "exact20": {"line": 400, "lineRule": "exact"},
}
WORDS = ("measure", "baseline", "paragraph", "height", "spacing", "document", "quarter", "result", "sample", "review")
TALIGNS = (None, "auto", "baseline", "center", "top", "bottom")


def _latin_words(n: int, start: int) -> str:
    """约 2.6 行宽的西文单词串（西文字宽按半个字估）。"""
    out, width, k = [], 0.0, start
    while width < 2.6 * n:
        word = WORDS[k % len(WORDS)]
        out.append(word)
        width += (len(word) + 1) * 0.47
        k += 1
    return " " + " ".join(out) + " "


def _runs(kind: str, font: str, sz: int) -> tuple[list[str], str]:
    n = CHARS_PER_LINE[sz]
    big = BIG[sz]

    def base(count: int) -> str:
        return r(ideographs(count), eastAsia=font, latin=LATIN, sz=sz)

    def sized(text: str, size: int, ea: str = font) -> str:
        return r(text, eastAsia=ea, latin=LATIN, sz=size)

    mark = ""
    if kind == "cjk":
        runs = [base(n + 6), sized(ideographs(2), big), base(2 * n)]
    elif kind == "other":
        runs = [base(n + 6), sized(ideographs(2), big, OTHER[font]), base(2 * n)]
    elif kind == "latin":
        runs = [base(n + 6), sized("Abg", big), base(2 * n)]
    elif kind == "space":
        runs = [base(n + 6), sized("  ", big), base(2 * n)]
    elif kind == "small":
        runs = [base(n + 6), sized(ideographs(2), SMALL[sz]), base(2 * n)]
    elif kind == "mark":
        runs = [base(3 * n + 6)]
        mark = f'<w:sz w:val="{big}"/><w:szCs w:val="{big}"/>'
    elif kind == "cross":
        runs = [base(2 * n - 3), sized(ideographs(6), big), base(2 * n)]
    elif kind == "near":
        runs = [base(n + 6), sized("Abg", NEAR[sz]), base(2 * n)]
    elif kind == "latinline":
        runs = [r(ideographs(n + 6) + _latin_words(n, sz) + ideographs(n), eastAsia=font, latin=LATIN, sz=sz)]
    elif kind == "latinrun":
        runs = [base(n + 6), sized(_latin_words(n, sz + 3), sz), base(n)]
    else:
        runs = [sized(ideographs(2), big), base(3 * n)]
    return runs, mark


def _para(kind: str, font: str, sz: int, spacing: str, talign: str | None = None) -> str:
    runs, mark = _runs(kind, font, sz)
    raw = f'<w:textAlignment w:val="{talign}"/>' if talign else ""
    return p(runs, jc="left", left=0, firstLine=0, right=right_indent(sz, CHARS_PER_LINE[sz] + 0.3),
             raw_after=raw, mark=mark, **SPACINGS[spacing])


def mixed_doc(grid: str | None):
    def build():
        parts, labels = [], []
        for font, sz in FONTS:
            for kind in KINDS:
                for spacing in SPACINGS:
                    parts.append(_para(kind, font, sz, spacing))
                    labels.append({"kind": kind, "spacing": spacing, "font": font, "sz": sz, "big": BIG[sz], "grid": grid})
        return {"body": "".join(parts), "final_sect": sect(grid=grid), "styles": styles_xml(sz=21), "labels": labels}

    return build


def talign_doc(grid: str | None):
    def build():
        parts, labels = [], []
        for font, sz in FONTS:
            for talign in TALIGNS:
                for kind in ("cjk", "latin"):
                    for spacing in ("single", "m15"):
                        parts.append(_para(kind, font, sz, spacing, talign))
                        labels.append({"kind": kind, "spacing": spacing, "talign": talign, "font": font, "sz": sz,
                                       "big": BIG[sz], "grid": grid})
        return {"body": "".join(parts), "final_sect": sect(grid=grid), "styles": styles_xml(sz=21), "labels": labels}

    return build


SAMPLES = {
    "y39_mixed_nogrid": ("一段里混排字号 / 字体时各行的行高与基线：无网格", mixed_doc(None)),
    "y39_mixed_lines": ("一段里混排字号 / 字体时各行的行高与基线：行网格 15.6pt", mixed_doc("lines")),
    "y39_talign_nogrid": ("textAlignment × 混排字号：无网格", talign_doc(None)),
    "y39_talign_lines": ("textAlignment × 混排字号：行网格 15.6pt", talign_doc("lines")),
}
