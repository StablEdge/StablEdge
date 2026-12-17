"""样例 y25（第 2 阶段 C1 批返工）：纯西文段落的三条规则，起因是公开集里一份西班牙文文档（TNR 12pt、compat 12、
东亚语言 en-US、左对齐）改用自算断行后变差。每条 Times New Roman / Calibri × 10.5 / 16pt。

- words：带重音字母的西文（西 / 法 / 德 / 波兰捷克）、西里尔、希腊文，夹 ¿ ¡ 与弯引号，右缩进扫 5 档可用宽。
  看 WPS 会不会在词中间（非 ASCII 字母前后）断行。
- tail：一行西文末词后跟一个西文标点（. , ; : ! ? ) ”），可用宽 = 排到末词为止的自然宽 + g × 标点宽，
  g = 1.2 / 0.9 / 0.6 / 0.3 / 0.05 / −0.15。g < 1 时标点已放不下：末词仍在第 1 行 = 行尾西文标点可以超出版心。
- sup：12 个上标（下标）词 + 同样 6 个，可用宽 = 这 12 个词按原字号的自然宽 × s，s = 0.50–0.80。
  第 1 行排下几个词 → 上标字的步进相对原字号的比例。

每条两份文档：c12en = 不写 compatibilityMode + doNotCompress + 缺省东亚语言 en-US（与那份文档相同）；
c15zh = 样例缺省设置（compat15 + compressPunctuation + zh-CN）。

y26 把 y25 里「c12en 行尾标点超出版心、c15zh 左对齐不超出」的三个因子（compat 12 / 14 / 15、东亚语言、标点压缩）拆开，
加 overflowPunct=0 对照、两个标点连排、] ’ %，并细扫上标比例。y27 补测 useAltKinsokuLineBreakRules、} … -、
汉字行的行尾西文标点，以及最小值行距遇行网格。y27 取 ideographs：本模块排在 MODULES 最后，新样例只加在字典末尾。

y28–y31 在 samples_space_c1b.py，y32 在 samples_snap_c1b.py。
"""

from ooxml_body import p, r
from ooxml_package import sect, styles_xml
from sample_base import CHARS_PER_LINE, FONTS, ideographs
from samples_punct_c1 import ALT_KINSOKU, _settings
from samples_shrink_c1 import SHRINK_LATIN, _latin_width
from samples_tables_c1 import doc as tables_doc
from samples_tables_c1 import tbl, tc, tr

SIZES = (21, 32)
TEXT_WIDTH_TWIPS = 8306
WORD_TEXTS = {
    "es": "En aquel tiempo dijo Jesús a sus discípulos: ¿Piensan que he venido a traer paz a la tierra? De ningún modo, "
          "estarán divididos ¡y cómo me angustio mientras llega! Tú eres artífice de justicia “según la tradición” "
          "y eucarístico corazón también de imitación.",
    "fr": "Où est né le garçon à côté de l’école française où l’élève très âgé a reçu un hôtel à Noël grâce à sa sœur "
          "aînée, déjà là depuis août, près d’une forêt de chênes verts et de châtaigniers énormes.",
    "de": "Über größere Straßen fährt der Müller täglich mit schönen Äpfeln für die Köchin, während Bäcker Jürgen süße "
          "Brötchen für fünfzig Gäste im Gemüsegarten hinter dem Rathaus zählt.",
    "pl": "Zażółć gęślą jaźń; příliš žluťoučký kůň úpěl ďábelské ódy, a łódź płynęła żwawo ku źródłom rzeki pośród "
          "ciemnych świerków.",
    "ru": "Съешь же ещё этих мягких французских булок да выпей чаю, сказал старый мельник своему младшему сыну перед "
          "долгой дорогой через зимний лес.",
    "el": "Ξεσκεπάζω την ψυχοφθόρα βδελυγμία και γράφω ταχύτατα μια μεγάλη ιστορία για τους φίλους που περίμεναν "
          "υπομονετικά στην άκρη του δρόμου.",
}
WORD_RIGHTS = (0, 400, 800, 1200, 1600)
TAIL_HEAD = "we go to it as we do so on it if we see the"
TAIL_WORD = "tierra"
TAIL_MARKS = ".,;:!?)”"
TAIL_G = (1.2, 0.9, 0.6, 0.3, 0.05, -0.15)
TAIL_REST = " next words follow here"
SUP_WORD = "nnnnnn"
SUP_COUNT = 12
SUP_SCALES = tuple(round(0.50 + 0.02 * k, 2) for k in range(16))


def _doc(parts: list[str], labels: list[dict], en: bool) -> dict:
    styles = styles_xml(sz=21)
    if en:
        styles = styles.replace('w:eastAsia="zh-CN"', 'w:eastAsia="en-US"')
    settings = _settings("", None, False) if en else _settings("", 15, True)
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles, "settings": settings, "labels": labels}


def _right(avail_pt: float) -> int:
    return round(TEXT_WIDTH_TWIPS - avail_pt * 20)


def words_doc(en: bool):
    def build():
        parts, labels = [], []
        for latin, _ in SHRINK_LATIN:
            for sz in SIZES:
                for lang, text in WORD_TEXTS.items():
                    for right in WORD_RIGHTS:
                        parts.append(p([r(text, latin=latin, eastAsia="宋体", sz=sz)], jc="left", firstLine=0, left=0, right=right))
                        labels.append({"kind": "words", "lang": lang, "right": right, "font": latin, "sz": sz})
        return _doc(parts, labels, en)

    return build


def tail_doc(en: bool):
    def build():
        parts, labels = [], []
        for latin, path in SHRINK_LATIN:
            for sz in SIZES:
                base = _latin_width(path, sz / 2, f"{TAIL_HEAD} {TAIL_WORD}")
                for jc in ("left", "both"):
                    for mark in TAIL_MARKS:
                        mark_w = _latin_width(path, sz / 2, mark)
                        for g in TAIL_G:
                            text = f"{TAIL_HEAD} {TAIL_WORD}{mark}{TAIL_REST}"
                            parts.append(p([r(text, latin=latin, eastAsia="宋体", sz=sz)], jc=jc, firstLine=0, left=0,
                                           right=_right(base + g * mark_w)))
                            labels.append({"kind": "tail", "mark": mark, "g": g, "jc": jc, "font": latin, "sz": sz,
                                           "head": len(f"{TAIL_HEAD}{TAIL_WORD}".replace(" ", "")), "markWidth": round(mark_w, 3)})
        return _doc(parts, labels, en)

    return build


def sup_doc(en: bool):
    def build():
        parts, labels = [], []
        line = " ".join([SUP_WORD] * SUP_COUNT)
        text = " ".join([SUP_WORD] * (SUP_COUNT + 6))
        for latin, path in SHRINK_LATIN:
            for sz in SIZES:
                natural = _latin_width(path, sz / 2, line)
                for vert in ("superscript", "subscript"):
                    for s in SUP_SCALES:
                        parts.append(p([r(text, latin=latin, eastAsia="宋体", sz=sz, vert=vert)], jc="left", firstLine=0,
                                       left=0, right=_right(natural * s)))
                        labels.append({"kind": "sup", "vert": vert, "s": s, "font": latin, "sz": sz, "word": len(SUP_WORD),
                                       "natural": round(natural, 2)})
        return _doc(parts, labels, en)

    return build


# ---- y26：y25 第一轮里 c12en 的行尾西文标点超出版心、c15zh 左对齐不超出；把三个因子拆开，并细扫上标比例 ----
TAIL2_MARKS = (".", ",", ";", ":", "!", "?", ")", "]", "”", "’", "%", ".)", "?!")
TAIL2_G = (1.2, 0.5, 0.05, -0.15)
FIT_D = (0.6, 0.3, 0.0, -0.3, -0.6, -0.9, -1.2)
NO_OVERFLOW = '<w:overflowPunct w:val="0"/>'
SUP_FINE_SIZES = (21, 24, 32, 44)
SUP_FINE_COUNT = 6
SUP_FINE_SCALES = tuple(round(0.640 + 0.001 * k, 3) for k in range(16))


def tail_factor_doc(compat: int | None, en: bool, compress: bool, flags: str = "", marks: tuple = TAIL2_MARKS):
    """左对齐。tail：同 y25，另加 overflowPunct=0 的一组、两个标点连排、] ’ %；
    fit：不带标点，可用宽 = 排到末词为止的自然宽 + d pt，量本机字体文件步进与 WPS 行宽的口径差。
    flags = 写进 w:compat 的开关（y27）。"""
    def build():
        parts, labels = [], []
        doc = {"compat": compat or 12, "lang": "en-US" if en else "zh-CN", "compress": compress}
        for latin, path in SHRINK_LATIN:
            for sz in SIZES:
                base = _latin_width(path, sz / 2, f"{TAIL_HEAD} {TAIL_WORD}")
                head = len(f"{TAIL_HEAD}{TAIL_WORD}".replace(" ", ""))
                def run(text, latin=latin, sz=sz):
                    return r(text, latin=latin, eastAsia="宋体", sz=sz)

                for d in FIT_D:
                    parts.append(p([run(f"{TAIL_HEAD} {TAIL_WORD}{TAIL_REST}")], jc="left", firstLine=0, left=0, right=_right(base + d)))
                    labels.append({"kind": "fit", "d": d, "font": latin, "sz": sz, "head": head, **doc})
                for overflow in (True, False):
                    for mark in marks:
                        mark_w = _latin_width(path, sz / 2, mark)
                        for g in TAIL2_G:
                            parts.append(p([run(f"{TAIL_HEAD} {TAIL_WORD}{mark}{TAIL_REST}")], jc="left", firstLine=0, left=0,
                                           right=_right(base + g * mark_w), raw_text="" if overflow else NO_OVERFLOW))
                            labels.append({"kind": "tail", "mark": mark, "g": g, "overflow": overflow, "font": latin, "sz": sz,
                                           "head": head, "markWidth": round(mark_w, 3), **doc})
        styles = styles_xml(sz=21)
        if en:
            styles = styles.replace('w:eastAsia="zh-CN"', 'w:eastAsia="en-US"')
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles,
                "settings": _settings(flags, compat, compress), "labels": labels}

    return build


# ---- y27：y26 定出「compat ≤ 14 + overflowPunct 时行尾西文标点 . , ; : ! ? ) ] 可整个超出版心」后的三个补测 ----
Y27_LATIN_MARKS = (".", ",", ")", "}", "…", "-")
CJK_TAIL_MARKS = (".", ",", ";", ":", "!", "?", ")", "]", "}", "%")
CJK_TAIL_G = (1.2, 0.5, 0.05, -0.3)
CJK_TAIL_REST = 8
TNR_PATH = SHRINK_LATIN[0][1]
ATLEAST_FONTS = (("宋体", 21), ("微软雅黑", 21), ("宋体", 32), ("微软雅黑", 32))
ATLEAST_SPECS = (360, 400, 600, 800)
ATLEAST_CHARS = {21: 100, 32: 64}
ATLEAST_CELL = 6000


def cjk_ascii_tail_doc(compat: int | None, compress: bool):
    """汉字行的行尾西文标点：n 个汉字 + 西文标点（Times New Roman）+ 8 个汉字，可用宽 = n em + g × 标点宽。
    g < 1 时标点已放不下：第 1 行仍是 n 字 + 标点 = 标点超出版心；n−1 字 = 连前一个字推走。两端 / 左对齐。"""
    def build():
        parts, labels = [], []
        for font, sz in FONTS:
            n = CHARS_PER_LINE[sz] - 4
            for jc in ("left", "both"):
                for mark in CJK_TAIL_MARKS:
                    mark_w = _latin_width(TNR_PATH, sz / 2, mark)
                    for g in CJK_TAIL_G:
                        text = ideographs(n) + mark + ideographs(CJK_TAIL_REST)
                        parts.append(p([r(text, eastAsia=font, latin="Times New Roman", sz=sz)], jc=jc, firstLine=0, left=0,
                                       right=_right(n * sz / 2 + g * mark_w)))
                        labels.append({"kind": "cjktail", "mark": mark, "g": g, "jc": jc, "font": font, "sz": sz, "head": n,
                                       "compat": compat or 12, "compress": compress})
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21),
                "settings": _settings("", compat, compress), "labels": labels}

    return build


def atleast_grid_doc():
    """最小值行距遇行网格（15.6pt）：指定值 18 / 20 / 30 / 40pt 都不是网格整数倍，正文段与单元格段各一份，
    每段至少 3 行，量段内行距。分辨「max(指定值, 自然行高吸附网格)」与「max(指定值, 自然行高) 再吸附网格」。"""
    def build():
        parts = []
        for font, sz in ATLEAST_FONTS:
            for spec in ATLEAST_SPECS:
                def run(font=font, sz=sz):
                    return r(ideographs(ATLEAST_CHARS[sz]), eastAsia=font, latin=font, sz=sz)

                parts.append(p([run()], jc="left", firstLine=0, left=0, line=spec, lineRule="atLeast"))
                cell = p([run()], jc="left", firstLine=0, left=0, line=spec, lineRule="atLeast")
                parts.append(tbl([tr([tc(cell, ATLEAST_CELL)])], [ATLEAST_CELL]))
        return tables_doc(parts)

    return build


def sup_fine_doc():
    def build():
        parts, labels = [], []
        line = " ".join([SUP_WORD] * SUP_FINE_COUNT)
        text = " ".join([SUP_WORD] * (SUP_FINE_COUNT + 3))
        for latin, path in SHRINK_LATIN:
            for sz in SUP_FINE_SIZES:
                natural = _latin_width(path, sz / 2, line)
                for s in SUP_FINE_SCALES:
                    parts.append(p([r(text, latin=latin, eastAsia="宋体", sz=sz, vert="superscript")], jc="left", firstLine=0,
                                   left=0, right=_right(natural * s)))
                    labels.append({"kind": "supfine", "s": s, "font": latin, "sz": sz, "word": len(SUP_WORD),
                                   "count": SUP_FINE_COUNT, "natural": round(natural, 2)})
        return _doc(parts, labels, True)

    return build


def _tail_factor_samples() -> dict:
    out = {}
    for compat, ctag in ((None, "c12"), (14, "c14"), (15, "c15")):
        for en in (True, False):
            for compress in (False, True):
                name = f"y26_latin_tail_{ctag}_{'en' if en else 'zh'}_{'cp' if compress else 'nc'}"
                desc = (f"行尾西文标点超出版心的条件：compat{compat or 12}、东亚语言 {'en-US' if en else 'zh-CN'}、"
                        f"{'compressPunctuation' if compress else 'doNotCompress'}，左对齐，含 overflowPunct=0 对照")
                out[name] = (desc, tail_factor_doc(compat, en, compress))
    return out


SAMPLES = {
    "y25_latin_words_c12en": ("带重音字母 / 西里尔 / 希腊文会不会词中断行：compat12、doNotCompress、东亚语言 en-US", words_doc(True)),
    "y25_latin_words_c15zh": ("带重音字母 / 西里尔 / 希腊文会不会词中断行：compat15、compressPunctuation、zh-CN", words_doc(False)),
    "y25_latin_tail_c12en": ("行尾西文标点能否超出版心：compat12、doNotCompress、东亚语言 en-US", tail_doc(True)),
    "y25_latin_tail_c15zh": ("行尾西文标点能否超出版心：compat15、compressPunctuation、zh-CN", tail_doc(False)),
    "y25_latin_sup_c12en": ("上标 / 下标字的步进比例：compat12、doNotCompress、东亚语言 en-US", sup_doc(True)),
    "y25_latin_sup_c15zh": ("上标 / 下标字的步进比例：compat15、compressPunctuation、zh-CN", sup_doc(False)),
    **_tail_factor_samples(),
    "y26_latin_sup_fine": ("上标步进比例细扫：s = 0.640–0.655 步长 0.001，TNR / Calibri × 10.5 / 12 / 16 / 22pt", sup_fine_doc()),
    "y27_latin_tail_c12_ctl": ("行尾西文标点超出版心：compat12 对照（. , ) } …）",
                               tail_factor_doc(None, True, False, "", Y27_LATIN_MARKS)),
    "y27_latin_tail_c12_alt": ("行尾西文标点超出版心：compat12 + useAltKinsokuLineBreakRules",
                               tail_factor_doc(None, True, False, ALT_KINSOKU, Y27_LATIN_MARKS)),
    "y27_cjk_ascii_tail_c12_nc": ("汉字行的行尾西文标点：compat12、doNotCompress", cjk_ascii_tail_doc(None, False)),
    "y27_cjk_ascii_tail_c14_nc": ("汉字行的行尾西文标点：compat14、doNotCompress", cjk_ascii_tail_doc(14, False)),
    "y27_cjk_ascii_tail_c14_cp": ("汉字行的行尾西文标点：compat14、compressPunctuation", cjk_ascii_tail_doc(14, True)),
    "y27_cjk_ascii_tail_c15_cp": ("汉字行的行尾西文标点：compat15、compressPunctuation", cjk_ascii_tail_doc(15, True)),
    "y27_atleast_grid": ("最小值行距 18 / 20 / 30 / 40pt 遇 15.6pt 行网格：正文段与单元格段", atleast_grid_doc()),
}
