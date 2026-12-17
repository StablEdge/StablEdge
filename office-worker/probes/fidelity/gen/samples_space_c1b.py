"""样例 y28–y31（第 2 阶段 C1 批返工，接 samples_latin_c1b.py）：字偶间距是否计入行宽、半角空格落在哪个字体上
（按邻字分情形）、行内有半角空格时放不下的开括号能挤进多少、行首的开括号 / 开引号能不能拿来挤。
"""

import re

from ooxml_body import p, r
from ooxml_package import sect, styles_xml
from sample_base import ideographs, with_hint
from samples_latin_c1b import SIZES, TAIL_HEAD, TAIL_REST, TAIL_WORD, TEXT_WIDTH_TWIPS, _right
from samples_punct_c1 import _settings
from samples_shrink_c1 import SHRINK_LATIN, _latin_width

KERN_TEXTS = ((TAIL_HEAD, TAIL_WORD), ("AV To Wa Ty Yo We LT P. r, y. VA Te", "AVATAR"))
KERN_D = tuple(round(0.6 - 0.3 * k, 1) for k in range(12))


def kern_fit_doc():
    """字偶间距（w:kern）是否计入行宽：y26 的 fit 段（可用宽 = 按字体文件步进算的自然宽 + d pt），文档缺省 kern=2（开）
    与 run 上写 kern=0（关）各一组；另加一句字偶调整多的大写文字。关掉后阈值回到 d = 0 即说明差值来自字偶间距。"""
    def build():
        parts, labels = [], []
        for latin, path in SHRINK_LATIN:
            for sz in SIZES:
                for t, (head_text, word) in enumerate(KERN_TEXTS):
                    base = _latin_width(path, sz / 2, f"{head_text} {word}")
                    head = len(f"{head_text}{word}".replace(" ", ""))
                    for kern in (True, False):
                        for d in KERN_D:
                            run = r(f"{head_text} {word}{TAIL_REST}", latin=latin, eastAsia="宋体", sz=sz)
                            if not kern:
                                run = run.replace("<w:sz ", '<w:kern w:val="0"/><w:sz ', 1)
                            parts.append(p([run], jc="left", firstLine=0, left=0, right=_right(base + d)))
                            labels.append({"kind": "kernfit", "text": t, "kern": kern, "d": d, "font": latin, "sz": sz, "head": head})
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21),
                "settings": _settings("", 14, False), "labels": labels}

    return build


# ---- y29：半角空格落在哪个字体上（西文槽位 0.23–0.25em 还是东亚字体 0.5em）----
SPACE_FONTS = (("Times New Roman", SHRINK_LATIN[0][1], "宋体"), ("Calibri", SHRINK_LATIN[1][1], "黑体"))
SPACE_COUNT = 20
SPACE_FILL = 60
SPACE_CASES = (
    # (名称, [(种类, 内容)…])：c = 汉字 n 个，l = 西文，s = 空格 n 个，| = 另起一个 run，h = 这个 run 写 hint=eastAsia
    ("汉字+空格+汉字 同一run", [("c", 4), ("s", SPACE_COUNT)]),
    ("汉字|空格|汉字 三个run", [("c", 4), ("|", 0), ("s", SPACE_COUNT), ("|", 0)]),
    ("西文+空格+西文 同一run", [("l", "abcd"), ("s", SPACE_COUNT), ("l", "abcd")]),
    ("西文|空格|西文 三个run", [("l", "abcd"), ("|", 0), ("s", SPACE_COUNT), ("|", 0), ("l", "abcd")]),
    ("西文+空格+汉字 同一run", [("l", "abcd"), ("s", SPACE_COUNT)]),
    ("西文|空格|汉字 三个run", [("l", "abcd"), ("|", 0), ("s", SPACE_COUNT), ("|", 0)]),
    ("汉字+空格+西文 同一run", [("c", 4), ("s", SPACE_COUNT), ("l", "abcd")]),
    ("汉字|空格|西文 三个run", [("c", 4), ("|", 0), ("s", SPACE_COUNT), ("|", 0), ("l", "abcd")]),
    ("段首空格+汉字", [("s", SPACE_COUNT)]),
    ("段首空格+西文", [("s", SPACE_COUNT), ("l", "abcd")]),
    ("数字+空格+汉字", [("l", "12"), ("s", SPACE_COUNT)]),
    ("全角括号|空格|全角括号", [("c", "（"), ("|", 0), ("s", SPACE_COUNT), ("|", 0), ("c", "）")]),
    ("汉字间逐个空格", [("cs", SPACE_COUNT)]),
    ("西文词间逐个空格", [("ls", SPACE_COUNT)]),
    ("汉字|空格 hint|汉字", [("c", 4), ("|", 0), ("h", 0), ("s", SPACE_COUNT), ("|", 0)]),
    ("西文|空格 hint|西文", [("l", "abcd"), ("|", 0), ("h", 0), ("s", SPACE_COUNT), ("|", 0), ("l", "abcd")]),
)


def space_font_doc():
    """每段 = 前缀（含 20 个半角空格）+ 60 个汉字，左对齐、compat15、run 上 kern=0。第 1 行排下几个汉字 → 20 个空格的总宽
    → 每个空格宽度（em），与西文字体（TNR 0.25 / Calibri 0.226）和东亚字体（0.5）的空格步进比。"""
    def build():
        parts, labels = [], []
        for latin, path, ea in SPACE_FONTS:
            for sz in SIZES:
                em = sz / 2
                for name, spec in SPACE_CASES:
                    runs, text, hint, fixed, head, autos, prev = [], "", False, 0.0, 0, 0, ""

                    def flush(runs=runs, latin=latin, ea=ea, sz=sz):
                        nonlocal text, hint
                        if text:
                            run = r(text, latin=latin, eastAsia=ea, sz=sz, kern=0)
                            runs.append(with_hint(run, "eastAsia") if hint else run)
                        text, hint = "", False

                    def add(kind: str, piece: str, em=em, path=path):
                        nonlocal text, fixed, head, autos, prev
                        text += piece
                        if kind == "s":
                            prev = "s"
                            return
                        fixed += len(piece) * em if kind == "c" else _latin_width(path, em, piece)
                        head += len(piece)
                        if prev and prev != "s" and prev != kind:
                            autos += 1
                        prev = kind

                    for kind, value in spec:
                        if kind == "|":
                            flush()
                        elif kind == "h":
                            hint = True
                        elif kind == "s":
                            add("s", " " * value)
                        elif kind == "c":
                            add("c", value if isinstance(value, str) else ideographs(value))
                        elif kind == "l":
                            add("l", value)
                        else:  # cs / ls：一个字（词）跟一个空格，重复 value 次
                            for _ in range(value):
                                add(kind[0], ideographs(1) if kind == "cs" else "ab")
                                add("s", " ")
                    if prev == "l":
                        autos += 1  # 前缀末尾的西文与后面的汉字直接相邻：一个中西文间距
                    text += ideographs(SPACE_FILL)
                    flush()
                    parts.append(p(runs, jc="left", firstLine=0, left=0))
                    labels.append({"kind": "spfont", "case": name, "font": latin, "ea": ea, "sz": sz, "head": head,
                                   "fixedPt": round(fixed, 3), "autos": autos, "spaces": SPACE_COUNT})
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21),
                "settings": _settings("", 15, True), "labels": labels}

    return build


# 第二轮：第一轮只有「前后都是西文字符的单个空格」是西文宽度。这里按邻字分情形重复排：（名称, 单元, 重复次数, 空格的 run）。
# 单元里「字」= 一个随机汉字；run = "" 同一个 run / "runs" 每组空格单独一个 run / "hint" 单独 run 且写 hint=eastAsia。
SPACE_CTX_CASES = (
    ("西文词间两个空格", "ab  ", 10, ""),
    ("西文词间三个空格", "ab   ", 7, ""),
    ("汉字+1空格+西文", "字 ab", 8, ""),
    ("西文+1空格+汉字", "ab 字", 8, ""),
    ("数字间1空格", "12 ", 12, ""),
    ("西文词间1空格 单独run", "ab ", 12, "runs"),
    ("西文词间1空格 单独run hint", "ab ", 12, "hint"),
    ("汉字间1空格 单独run", "字 ", 12, "runs"),
    ("西文句点后两个空格", "ab.  ", 8, ""),
    ("西文逗号后1空格", "ab, ", 12, ""),
    # 空格挨着全角标点：标点按 1em 计，算出来的「空格宽」明显小于 0.5em = 标点或空格被挤掉了一部分。
    ("空格+开括号", " （字", 8, ""),
    ("闭括号+空格", "字） ", 8, ""),
    ("空格+书名号", " 《字", 8, ""),
    ("逗号+空格", "字， ", 8, ""),
)


def space_ctx_doc():
    def build():
        parts, labels = [], []
        for latin, path, ea in SPACE_FONTS:
            for sz in SIZES:
                em = sz / 2
                for name, unit, reps, mode in SPACE_CTX_CASES:
                    prefix = "".join(ideographs(1) if ch == "字" else ch for ch in unit * reps)
                    pieces = re.findall(r" +|[\x21-\x7e]+|[^\x20-\x7e]+", prefix)
                    fixed = sum(0 if piece[0] == " " else
                                (_latin_width(path, em, piece) if piece[0] < "\x7f" else len(piece) * em) for piece in pieces)
                    full = prefix + ideographs(SPACE_FILL)
                    autos = len(re.findall(r"(?<=[A-Za-z0-9])(?=[^\x20-\x7e])|(?<=[^\x20-\x7e])(?=[A-Za-z0-9])", full))
                    font = {"latin": latin, "eastAsia": ea, "sz": sz, "kern": 0}
                    if mode:
                        runs = [with_hint(r(piece, **font), "eastAsia") if mode == "hint" and piece[0] == " " else r(piece, **font)
                                for piece in pieces] + [r(full[len(prefix):], **font)]
                    else:
                        runs = [r(full, **font)]
                    parts.append(p(runs, jc="left", firstLine=0, left=0))
                    labels.append({"kind": "spctx", "case": name, "font": latin, "ea": ea, "sz": sz,
                                   "head": len(prefix.replace(" ", "")), "fixedPt": round(fixed, 3), "autos": autos,
                                   "spaces": prefix.count(" ")})
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21),
                "settings": _settings("", 15, True), "labels": labels}

    return build


# ---- y30：行内有半角空格（0.5em 的东亚空格）时，放不下的开括号能挤进多少 ----
# 起因：一份 compat 14 两端对齐的文档里「…参与 （项目名称）  （项…」，排到第二个开括号为止缺 0.89em，WPS 仍留在本行；
# 没有空格时的界线是 0.5em（r13）。每段 = 3 个「甲甲，」+ 汉字 + k 个空格 + 「（」+ 汉字，可用宽 = 排到「（」为止 − h·em。
# where = "pre" 空格紧挨在「（」前；"mid" 空格在行中间（与「（」隔 4 个汉字）。
SPACE_SQUEEZE_FONTS = (("宋体", 24, 28), ("黑体", 32, 20))
SPACE_SQUEEZE_H = (0.2, 0.45, 0.55, 0.7, 0.85, 0.95, 1.1, 1.3)
SPACE_SQUEEZE_CASES = ((0, "pre"), (1, "pre"), (2, "pre"), (3, "pre"), (2, "mid"), (3, "mid"))


def space_squeeze_doc(compat: int, jc: str):
    def build():
        parts, labels = [], []
        for ea, sz, count in SPACE_SQUEEZE_FONTS:
            em = sz / 2
            for spaces, where in SPACE_SQUEEZE_CASES:
                for h in SPACE_SQUEEZE_H:
                    body = ideographs(count - 10)
                    cut = len(body) if where == "pre" else len(body) - 4
                    text = ("".join(ideographs(2) + "，" for _ in range(3)) + body[:cut] + " " * spaces + body[cut:]
                            + "（" + ideographs(40))
                    avail = (count + 0.5 * spaces - h) * em
                    parts.append(p([r(text, latin="Times New Roman", eastAsia=ea, sz=sz, kern=0)], jc=jc, firstLine=0, left=0,
                                   right=round(TEXT_WIDTH_TWIPS - avail * 20)))
                    labels.append({"kind": "spsq", "ea": ea, "sz": sz, "spaces": spaces, "where": where, "h": h,
                                   "head": count - 1})
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21),
                "settings": _settings("", compat, True), "labels": labels}

    return build


# 第二轮：第一轮里「紧挨在（前的空格」把界线从 0.5em 抬到约 1em，但与「可挤标点总量 2em」的上限重合。这里改变可挤标点数（逗号 1 / 3 / 5 个）、
# 空格宽度（空格单独 run、字号加倍 = 1em 宽）、放不下的是普通汉字而不是开括号。（名称, 逗号数, 空格数, 空格字号倍数, 是否开括号）
SPACE_SQUEEZE2_H = (0.2, 0.45, 0.55, 0.95, 1.1, 1.45, 1.6, 1.95, 2.1, 2.6)
SPACE_SQUEEZE2_CASES = (
    ("逗1 空0", 1, 0, 1, True), ("逗1 空1", 1, 1, 1, True), ("逗5 空0", 5, 0, 1, True), ("逗5 空1", 5, 1, 1, True),
    ("逗5 空2", 5, 2, 1, True), ("逗3 大空1", 3, 1, 2, True), ("逗5 大空1", 5, 1, 2, True),
    ("逗3 空0 字", 3, 0, 1, False), ("逗3 空1 字", 3, 1, 1, False), ("逗5 空2 字", 5, 2, 1, False),
)


def space_squeeze2_doc(compat: int):
    def build():
        parts, labels = [], []
        for ea, sz, count in SPACE_SQUEEZE_FONTS:
            em = sz / 2
            font = {"latin": "Times New Roman", "eastAsia": ea, "kern": 0}
            for name, commas, spaces, scale, bracket in SPACE_SQUEEZE2_CASES:
                for h in SPACE_SQUEEZE2_H:
                    head = "".join(ideographs(2) + "，" for _ in range(commas)) + ideographs(count - 1 - 3 * commas)
                    tail = ("（" if bracket else ideographs(1)) + ideographs(40)
                    runs = [r(head, sz=sz, **font)]
                    if spaces:
                        runs.append(r(" " * spaces, sz=sz * scale, **font))
                    runs.append(r(tail, sz=sz, **font))
                    avail = (count + 0.5 * scale * spaces - h) * em
                    parts.append(p(runs, jc="both", firstLine=0, left=0, right=round(TEXT_WIDTH_TWIPS - avail * 20)))
                    labels.append({"kind": "spsq2", "ea": ea, "sz": sz, "case": name, "h": h, "head": count - 1,
                                   "bracket": bracket})
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21),
                "settings": _settings("", compat, True), "labels": labels}

    return build


# ---- y31：行首的开括号 / 开引号能不能拿来挤 ----
# 起因：y30 的第 2 行以「（」开头、行内没有别的标点，行末缺 0.1–0.2em 时 WPS 把字推走（compat 14 / 15 都是）。
# 位置：first = 段首无缩进；indent = 段首缩进 2 字；cont = 续行行首。commas = 开括号之后的行内逗号数（0 / 1）：
# compat 15 下缺 0.55 / 0.8em 时一个逗号不够挤（每个标点 ≤ 0.5em），留得下 = 行首开括号也出了力。
LINE_START_OPENERS = ("（", "《", "“")
LINE_START_H = (0.2, 0.45, 0.55, 0.8)
LINE_START_CASES = tuple((pos, commas) for pos in ("first", "indent", "cont") for commas in (0, 1))


def line_start_open_doc(compat: int):
    def build():
        parts, labels = [], []
        for ea, sz, count in SPACE_SQUEEZE_FONTS:
            em = sz / 2
            for opener in LINE_START_OPENERS:
                for pos, commas in LINE_START_CASES:
                    for h in LINE_START_H:
                        line = opener + (ideographs(4) + "，" if commas else "") + ideographs(60)
                        text = (ideographs(count - 1) if pos == "cont" else "") + line
                        indent = 2 if pos == "indent" else 0
                        avail = (count + indent - h) * em
                        parts.append(p([r(text, latin="Times New Roman", eastAsia=ea, sz=sz, kern=0)], jc="both",
                                       firstLine=round(indent * em * 20), left=0,
                                       right=round(TEXT_WIDTH_TWIPS - avail * 20)))
                        labels.append({"kind": "lso", "ea": ea, "sz": sz, "opener": opener, "pos": pos, "commas": commas,
                                       "h": h, "line": 2 if pos == "cont" else 1, "head": count - 1})
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21),
                "settings": _settings("", compat, True), "labels": labels}

    return build


SAMPLES = {
    "y28_latin_kern_fit": ("字偶间距是否计入行宽：kern 开 / 关 × TNR / Calibri × 10.5 / 16pt", kern_fit_doc()),
    "y29_space_font": ("半角空格落在西文字体还是东亚字体上：前后是汉字 / 西文 / 全角括号、同一 run 或单独 run、hint，"
                       "TNR+宋体 / Calibri+黑体 × 10.5 / 16pt", space_font_doc()),
    "y30_space_squeeze_c14": ("行内有半角空格时放不下的开括号能挤进多少：compat 14 两端对齐，宋体 12pt / 黑体 16pt",
                              space_squeeze_doc(14, "both")),
    "y30_space_squeeze_c14_left": ("同上，compat 14 左对齐", space_squeeze_doc(14, "left")),
    "y30_space_squeeze_c15": ("同上，compat 15 两端对齐", space_squeeze_doc(15, "both")),
    "y30_space_squeeze2_c14": ("同上第二轮：可挤标点 1 / 3 / 5 个、空格加宽、放不下的是普通汉字，compat 14", space_squeeze2_doc(14)),
    "y30_space_squeeze2_c15": ("同上，compat 15", space_squeeze2_doc(15)),
    "y31_line_start_open_c14": ("行首的开括号 / 书名号 / 开引号能不能拿来挤：段首 / 段首缩进 / 续行，compat 14", line_start_open_doc(14)),
    "y31_line_start_open_c15": ("同上，compat 15", line_start_open_doc(15)),
    "y29_space_ctx": ("半角空格按邻字取字体：西文词间 1 / 2 / 3 个空格、汉字与西文之间、数字间、西文标点后、空格单独 run", space_ctx_doc()),
}
