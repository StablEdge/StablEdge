"""样例 y43 段落边框（w:pBdr）的用例表（构造函数与 SAMPLES 在 samples_borders_c2a.py）。

用例覆盖：单边（上 / 下，线宽与 space 各两档）、四边、相邻同边框的段落（合并成一组）、between（两段都有 / 只有一段有 /
两段的 between 不同）、缩进不同 / 线宽不同 / 颜色不同的相邻段、只有左右边、空段、双线。
"""

SIDES = ("top", "left", "bottom", "right")


def bdr(sides: dict, between: tuple | None = None) -> str:
    """sides: {边: (线宽 1/8pt, space pt[, 线型[, 颜色]])}；between 同样写法。"""
    items = dict(sides)
    if between:
        items["between"] = between
    out = []
    for side in (*SIDES, "between"):
        if side not in items:
            continue
        sz, space, *rest = items[side]
        val = rest[0] if rest else "single"
        color = rest[1] if len(rest) > 1 else "auto"
        if sz is None:  # 只写线型（用 nil / none 取消边框的常见写法）
            out.append(f'<w:{side} w:val="{val}"/>')
            continue
        out.append(f'<w:{side} w:val="{val}" w:sz="{sz}" w:space="{space}" w:color="{color}"/>')
    return f"<w:pBdr>{''.join(out)}</w:pBdr>"


def box(sz: int = 4, space: int = 1, between: tuple | None = None, val: str = "single", color: str = "auto") -> str:
    return bdr({side: (sz, space, val, color) for side in SIDES}, between)


# (用例名, [(边框 XML, 段落属性)…])；每个用例后面自动跟一个参照段。
BORDER_CASES = [
    ("plain", [("", {})]),
    ("bottom 4/1", [(bdr({"bottom": (4, 1)}), {})]),
    ("bottom 12/4", [(bdr({"bottom": (12, 4)}), {})]),
    ("top 4/1", [(bdr({"top": (4, 1)}), {})]),
    ("top 12/6", [(bdr({"top": (12, 6)}), {})]),
    ("box x3", [(box(), {})] * 3),
    ("box | box+btw 4/1", [(box(), {}), (box(between=(4, 1)), {})]),
    ("box+btw 4/1 | box", [(box(between=(4, 1)), {}), (box(), {})]),
    ("box+btw 12/3 x2", [(box(between=(12, 3)), {})] * 2),
    ("box+btw 12/3 | box+btw 4/1", [(box(between=(12, 3)), {}), (box(between=(4, 1)), {})]),
    ("box+btw 4/1 | box+btw 12/3", [(box(between=(4, 1)), {}), (box(between=(12, 3)), {})]),
    ("box | box left420", [(box(), {}), (box(), {"left": 420})]),
    ("box 4/1 | box 12/1", [(box(), {}), (box(12, 1), {})]),
    ("box | box red", [(box(), {}), (box(color="FF0000"), {})]),
    ("bottom 4/4 x3", [(bdr({"bottom": (4, 4)}), {})] * 3),
    ("top 4/1 x2", [(bdr({"top": (4, 1)}), {})] * 2),
    ("left+right 4/4", [(bdr({"left": (4, 4), "right": (4, 4)}), {})]),
    ("empty bottom 6/1", [(bdr({"bottom": (6, 1)}), {"empty": True})]),
    ("bottom 4/4 after120 | before200", [(bdr({"bottom": (4, 4)}), {"after": 120}), ("", {"before": 200})]),
    ("box two lines", [(box(), {"lines": 2})]),
    ("bottom 48/31", [(bdr({"bottom": (48, 31)}), {})]),
    ("top+bottom 4/1 x2", [(bdr({"top": (4, 1), "bottom": (4, 1)}), {})] * 2),
    ("between-only 4/1 x2", [(bdr({}, between=(4, 1)), {})] * 2),
    ("bottom double 4/1", [(bdr({"bottom": (4, 1, "double")}), {})]),
    ("bottom double 12/1", [(bdr({"bottom": (12, 1, "double")}), {})]),
    ("box x2 after120", [(box(), {"after": 120})] * 2),
    ("box+btw 4/1 x2 after120", [(box(between=(4, 1)), {"after": 120})] * 2),
]


def _edges(top: tuple | None, bottom: tuple | None, between: tuple | None = None) -> str:
    sides = {k: v for k, v in (("top", top), ("bottom", bottom)) if v}
    return bdr(sides, between)


# 第二组：between 的 space 取自哪条边、合并看哪些属性、各线型的线宽、合并组跨页。
LINE_STYLES = ("dotted", "dashed", "dotDash", "thick", "triple", "wave", "doubleWave", "dashSmallGap",
               "thinThickSmallGap", "thickThinSmallGap", "thinThickThinSmallGap", "thinThickMediumGap",
               "thinThickLargeGap", "threeDEmboss", "inset", "outset", "nil", "none")
BORDER_CASES_B = [
    ("plain", [("", {})]),
    ("box 4/4+btw 4/1 x2", [(box(4, 4, between=(4, 1)), {})] * 2),
    ("box 4/4 | box 4/4+btw 4/1", [(box(4, 4), {}), (box(4, 4, between=(4, 1)), {})]),
    ("box 4/4+btw 4/1 | box 4/4", [(box(4, 4, between=(4, 1)), {}), (box(4, 4), {})]),
    ("between-only 12/6 x2", [(bdr({}, between=(12, 6)), {})] * 2),
    ("top 4/2 bottom 4/5 btw 8/1 x2", [(_edges((4, 2), (4, 5), (8, 1)), {})] * 2),
    ("bottom 4/4 btw 4/1 x2", [(_edges(None, (4, 4), (4, 1)), {})] * 2),
    ("top 4/4 btw 4/1 x2", [(_edges((4, 4), None, (4, 1)), {})] * 2),
    ("box+btw 4/1 x3", [(box(between=(4, 1)), {})] * 3),
    ("box+btw 4/1 | box | box+btw 4/1", [(box(between=(4, 1)), {}), (box(), {}), (box(between=(4, 1)), {})]),
    ("box 4/1 | box 4/4", [(box(), {}), (box(4, 4), {})]),
    ("box single | box double", [(box(), {}), (box(val="double"), {})]),
    ("box | box firstLine420", [(box(), {}), (box(), {"firstLine": 420})]),
    ("box | box right420", [(box(), {}), (box(), {"right": 420})]),
    ("box | box hanging420 left420", [(box(), {}), (box(), {"left": 420, "hanging": 420})]),
    ("box | box center", [(box(), {}), (box(), {"jc": "center"})]),
    ("box | box bottom differs", [(box(), {}), (bdr({"top": (4, 1), "left": (4, 1), "bottom": (12, 1), "right": (4, 1)}), {})]),
    ("box | box left differs", [(box(), {}), (bdr({"top": (4, 1), "left": (12, 1), "bottom": (4, 1), "right": (4, 1)}), {})]),
    ("box | plain | box", [(box(), {}), ("", {}), (box(), {})]),
    ("box | empty box | box", [(box(), {}), (box(), {"empty": True}), (box(), {})]),
    ("bottom 4/0", [(bdr({"bottom": (4, 0)}), {})]),
    ("bottom 2/1", [(bdr({"bottom": (2, 1)}), {})]),
    ("bottom 96/1", [(bdr({"bottom": (96, 1)}), {})]),
    ("top 4/1 before200", [(bdr({"top": (4, 1)}), {"before": 200})]),
    ("box x2 before200 after120", [(box(), {"before": 200, "after": 120})] * 2),
    ("box x2 pageBreakBefore", [(box(), {}), (box(), {"pageBreakBefore": True})]),
    ("box+btw x2 pageBreakBefore", [(box(between=(4, 1)), {}), (box(between=(4, 1)), {"pageBreakBefore": True})]),
    *[(f"bottom {val} 8/1", [(bdr({"bottom": (8, 1, val)}), {})]) for val in LINE_STYLES],
    *[(f"bottom {val} 24/1", [(bdr({"bottom": (24, 1, val)}), {})]) for val in LINE_STYLES],
]


# 第三组：nil / none 占不占高度、各线型在更多线宽下的高度。
LINE_STYLES_C = ("single", "double", *LINE_STYLES[:-2], "threeDEngrave", "dashDotStroked", "dotDotDash",
                 "thickThinMediumGap", "thickThinLargeGap", "thinThickThinMediumGap", "thinThickThinLargeGap")
BORDER_CASES_C = [
    ("plain", [("", {})]),
    ("bottom nil bare", [(bdr({"bottom": (None, None, "nil")}), {})]),
    ("bottom none bare", [(bdr({"bottom": (None, None, "none")}), {})]),
    ("bottom nil 4/0", [(bdr({"bottom": (4, 0, "nil")}), {})]),
    ("bottom nil 4/4", [(bdr({"bottom": (4, 4, "nil")}), {})]),
    ("bottom none 4/0", [(bdr({"bottom": (4, 0, "none")}), {})]),
    ("bottom none 4/4", [(bdr({"bottom": (4, 4, "none")}), {})]),
    ("bottom none 48/4", [(bdr({"bottom": (48, 4, "none")}), {})]),
    ("top nil 4/4", [(bdr({"top": (4, 4, "nil")}), {})]),
    ("bottom single bare", [(bdr({"bottom": (None, None, "single")}), {})]),
    *[(f"bottom {val} {size}/1", [(bdr({"bottom": (size, 1, val)}), {})]) for size in (4, 12, 48) for val in LINE_STYLES_C],
]


# 第四组：写成 none / nil 但带 space 的边（模板样式里常见 sz=0 space=1 / 4 / 8）单独、成组、上下都写时占多少。
_NONE_BOX = bdr({"top": (0, 1, "none"), "left": (0, 4, "none"), "bottom": (0, 1, "none"), "right": (0, 4, "none")})
_NIL_BOTTOM = bdr({"bottom": (4, 4, "nil")})
BORDER_CASES_D = [
    ("plain", [("", {})]),
    ("none0 box 1/4", [(_NONE_BOX, {})]),
    ("none0 box 1/4 x3", [(_NONE_BOX, {})] * 3),
    ("bottom none 0/1", [(bdr({"bottom": (0, 1, "none")}), {})]),
    ("bottom none 0/8", [(bdr({"bottom": (0, 8, "none")}), {})]),
    ("top none 0/8", [(bdr({"top": (0, 8, "none")}), {})]),
    ("top+bottom none 0/8", [(bdr({"top": (0, 8, "none"), "bottom": (0, 8, "none")}), {})]),
    ("top+bottom none 0/8 x3", [(bdr({"top": (0, 8, "none"), "bottom": (0, 8, "none")}), {})] * 3),
    ("bottom nil 4/4 x3", [(_NIL_BOTTOM, {})] * 3),
    ("top+bottom nil 4/4", [(bdr({"top": (4, 4, "nil"), "bottom": (4, 4, "nil")}), {})]),
    ("bottom nil 4/4 then single", [(_NIL_BOTTOM, {}), (bdr({"bottom": (4, 4)}), {})]),
    ("top single 4/4 bottom nil 4/4", [(bdr({"top": (4, 4), "bottom": (4, 4, "nil")}), {})]),
    ("bottom nil 4/4 after200", [(_NIL_BOTTOM, {"after": 200})]),
]
