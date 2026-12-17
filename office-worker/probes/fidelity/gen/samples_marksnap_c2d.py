"""样例 y48：w:snapToGrid w:val="0" 写在字符属性里（run 的 w:rPr、段落标记的 w:pPr/w:rPr）时管不管行网格。

OOXML 里 snapToGrid 有两处：段落属性（整段的行不对齐行网格）和字符属性（这些字不对齐字符网格）。
真实公文里常见只在段落标记或个别 run 的字符属性上写 0。这里量：这种写法下行距还是不是整数格，
以及字符网格（linesAndChars + charSpace）下每行容纳的字数变不变。

每份文档 2 字体 × 2 字号，各 9 段同样长的字：
- ctrl：什么都不写（对照，对齐网格）；
- ppr：段落属性写 0（对照，不对齐行网格）；
- mark：只在段落标记的字符属性写 0；
- runs：全部 run 的字符属性写 0；
- half：前一半的 run 写 0，后一半不写；
- both：段落标记和全部 run 都写 0；
- ctrl_ind / ppr_ind / runs_ind：同 ctrl / ppr / runs，另加首行缩进 2 字符（按字符数写的缩进量随不随字符网格加宽）。
行网格 20pt（与四种自然行高都不成整数倍），行距 ÷ 20 是不是整数一眼可辨。
正文用模块内固定的字，不取全局字序列。
"""

from xml.sax.saxutils import escape

from ooxml_body import p
from ooxml_package import sect, styles_xml

PITCH = 400
CHAR_SPACE = 2048  # 每字加 0.5pt
FONTS = ("宋体", "微软雅黑")
SIZES = (21, 28)
VARIANTS = ("ctrl", "ppr", "mark", "runs", "half", "both", "ctrl_ind", "ppr_ind", "runs_ind")
SNAP_OFF = '<w:snapToGrid w:val="0"/>'
BASE = "风吹过山谷带来远方的消息人们在河边停下脚步看云从东边慢慢移到西边田里的麦子已经黄了"
TEXT = (BASE * 3)[:100]


def _run(text: str, font: str, sz: int, snap_off: bool) -> str:
    fonts = f'<w:rFonts w:ascii="{font}" w:hAnsi="{font}" w:eastAsia="{font}"/>'
    size = f'<w:sz w:val="{sz}"/><w:szCs w:val="{sz}"/>'
    # schema 顺序：snapToGrid 在 sz 之前（rFonts … snapToGrid … sz）。
    return (f'<w:r><w:rPr>{fonts}{SNAP_OFF if snap_off else ""}{size}</w:rPr>'
            f'<w:t xml:space="preserve">{escape(text)}</w:t></w:r>')


def _paragraph(label: str, font: str, sz: int) -> str:
    variant, _, indent = label.partition("_")
    first_line = {"firstLineChars": 200, "firstLine": 2 * sz * 10} if indent else {"firstLine": 0}
    half = len(TEXT) // 2
    first_off = variant in ("runs", "half", "both")
    second_off = variant in ("runs", "both")
    runs = [_run(TEXT[:half], font, sz, first_off), _run(TEXT[half:], font, sz, second_off)]
    mark = SNAP_OFF if variant in ("mark", "both") else ""
    return p(runs, jc="left", left=0, mark=mark, snap=False if variant == "ppr" else None, **first_line)


def marksnap_doc(grid: str, char_space: int | None):
    def build():
        parts, labels = [], []
        for font in FONTS:
            for sz in SIZES:
                for variant in VARIANTS:
                    parts.append(_paragraph(variant, font, sz))
                    labels.append({"font": font, "sz": sz, "variant": variant, "grid": grid, "pitchPt": PITCH / 20})
        return {"body": "".join(parts), "final_sect": sect(grid=grid, pitch=PITCH, char_space=char_space),
                "styles": styles_xml(sz=21), "labels": labels}

    return build


SAMPLES = {
    "y48_marksnap_lines": ("字符属性里的 snapToGrid=0 管不管行网格：行网格 20pt", marksnap_doc("lines", None)),
    "y48_marksnap_chars": ("字符属性里的 snapToGrid=0 管不管行 / 字符网格：行与字符网格，每字加 0.5pt",
                           marksnap_doc("linesAndChars", CHAR_SPACE)),
}
