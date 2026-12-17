"""特性矩阵最小样例 n–q：段落杂项、标点压缩与 settings、字符属性、少见特性、缺失字体替换。"""

from corpus import cn, mixed
from ooxml_body import p, r
from ooxml_package import sect, settings_xml, styles_xml

STYLES = styles_xml(sz=24)
PUNCT_TEXT = [
    "（一）关于“十四五”规划中期评估的意见，请各单位于5月20日前反馈；（二）《实施方案》第三条：“严格落实责任。”",
    "经研究，同意你单位《关于申请设立项目专项资金的请示》（〔2026〕12号），具体事项如下：一、资金规模；二、使用范围；三、监督管理。",
    "会议强调：要坚持“稳中求进”总基调——统筹发展和安全，确保各项任务“落地、落细、落实”！请各部门认真贯彻执行。",
]


def _labelled(cases):
    parts, labels = [], []
    for label, xml in cases:
        parts.append(xml)
        labels.append({"case": label})
    return parts, labels


def para_misc_doc():
    tab_text = "项目名称\t负责部门\t金额\t12.50"
    cases = [
        ("before240 after240", p(cn(0), before=240, after=240)),
        ("contextualSpacing #1 before240 after240", p(cn(1), before=240, after=240, contextualSpacing=True)),
        ("contextualSpacing #2 before240 after240", p(cn(2), before=240, after=240, contextualSpacing=True)),
        ("beforeLines100 afterLines50", p(cn(3), beforeLines=100, before=312, afterLines=50, after=156)),
        ("beforeAutospacing", p(cn(4), beforeAuto=True, before=100)),
        ("tabs left/center/right/decimal leader=dot", p(tab_text, tabs=[("left", 2000), ("center", 4200), ("decimal", 7000, "dot")])),
        ("default tab stop 420", p("甲\t乙\t\t丙\t丁")),
        ("tab right 8300 leader dot", p("第一章　总则\t1", tabs=[("right", 8300, "dot")])),
        ("jc=distribute", p(cn(5)[:50], jc="distribute")),
        ("jc=center short", p(cn(6)[:20], jc="center")),
        ("firstLineChars200", p(cn(7), firstLineChars=200, firstLine=480)),
        ("leftChars200 hangingChars200", p(cn(8), leftChars=200, left=480, hangingChars=200, hanging=480)),
        ("textAlignment center mixed sizes", p([r(cn(9)[:20]), r("大字", sz=40), r(cn(9)[20:60])], raw_after='<w:textAlignment w:val="center"/>')),
    ]
    parts, labels = _labelled(cases)
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": STYLES, "labels": labels}


def punct_doc(compress: bool, grid: str | None = None, char_space: int | None = None):
    def build():
        cases = []
        for i, text in enumerate(PUNCT_TEXT):
            cases.append((f"punct#{i} default", p(text, firstLineChars=200, firstLine=480)))
            cases.append((f"punct#{i} overflowPunct=0", p(text, firstLineChars=200, firstLine=480, raw_text='<w:overflowPunct w:val="0"/>')))
            cases.append((f"punct#{i} kinsoku=0", p(text, firstLineChars=200, firstLine=480, raw_text='<w:kinsoku w:val="0"/>')))
            cases.append((f"punct#{i} topLinePunct", p(text, firstLineChars=200, firstLine=480, raw_text="<w:topLinePunct/>")))
        for i in range(4):
            cases.append((f"mix#{i} autoSpace default", p(mixed(i), firstLineChars=200, firstLine=480)))
            cases.append((f"mix#{i} autoSpaceDE/DN=0", p(mixed(i), firstLineChars=200, firstLine=480,
                                                           raw_text='<w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/>')))
        parts, labels = _labelled(cases)
        csc = "" if compress else '<w:characterSpacingControl w:val="doNotCompress"/>'
        settings = settings_xml() if compress else settings_xml().replace('<w:characterSpacingControl w:val="compressPunctuation"/>', csc)
        return {"body": "".join(parts), "final_sect": sect(grid=grid, char_space=char_space), "styles": STYLES,
                "settings": settings, "labels": labels}

    return build


def rpr_doc():
    base = cn(1) + cn(2)
    cases = [
        ("plain", p(base)),
        ("spacing +20", p([r(base, spacing=20)])),
        ("spacing -10", p([r(base, spacing=-10)])),
        ("w=80", p([r(base, w=80)])),
        ("w=150", p([r(base, w=150)])),
        ("position +6 (one run)", p([r(base[:20]), r("上移文字", position=6), r(base[20:])])),
        ("position -6 (one run)", p([r(base[:20]), r("下移文字", position=-6), r(base[20:])])),
        ("superscript", p([r(base[:30]), r("12", vert="superscript"), r(base[30:])])),
        ("subscript", p([r(base[:30]), r("12", vert="subscript"), r(base[30:])])),
        ("bold", p([r(base, b=True)])),
        ("one big run sz36", p([r(base[:30]), r("强调", sz=36), r(base[30:])])),
    ]
    parts, labels = _labelled(cases)
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": STYLES, "labels": labels}


def ruby(base: str, text: str) -> str:
    return (
        '<w:r><w:ruby><w:rubyPr><w:rubyAlign w:val="distributeSpace"/><w:hps w:val="12"/><w:hpsRaise w:val="22"/>'
        f'<w:hpsBaseText w:val="24"/><w:lid w:val="zh-CN"/></w:rubyPr><w:rt><w:r><w:rPr><w:sz w:val="12"/></w:rPr><w:t>{text}</w:t></w:r></w:rt>'
        f"<w:rubyBase><w:r><w:t>{base}</w:t></w:r></w:rubyBase></w:ruby></w:r>"
    )


def rare_doc():
    fit = '<w:r><w:rPr><w:fitText w:val="1920" w:id="1"/></w:rPr><w:t>姓名</w:t></w:r>'
    cases = [
        ("fitText 姓名→4 字宽", p([fit, r("：张三　" + cn(0)[:40])])),
        ("ruby", p([r(cn(1)[:10]), ruby("中", "zhōng"), ruby("国", "guó"), r(cn(1)[10:60])])),
        ("plain after ruby", p(cn(2))),
    ]
    parts, labels = _labelled(cases)
    extra = '<w:noLineBreaksAfter w:lang="zh-CN" w:val="$([{£¥·‘“〈《「『【〔〖（．［｛￡￥"/>' \
            '<w:noLineBreaksBefore w:lang="zh-CN" w:val="!%),.:;?]}¢°·’”…‰′″›℃∶、。〃〉》」』】〕〗〞︶︺︾﹀﹄﹚﹜﹞！＂％＇），．：；？］｝～￠"/>'
    parts += [p(t, firstLineChars=200, firstLine=480) for t in PUNCT_TEXT]
    labels += [{"case": f"punct#{i} with noLineBreaks settings"} for i in range(len(PUNCT_TEXT))]
    return {"body": "".join(parts), "final_sect": sect(grid="linesAndChars", char_space=-849), "styles": STYLES,
            "settings": settings_xml(extra), "labels": labels}


MISSING_FONTS = ["仿宋_GB2312", "楷体_GB2312", "方正小标宋简体", "方正仿宋_GBK", "华文中宋", "FZXiaoBiaoSong-B05S", "不存在的字体甲"]


def font_fallback_doc():
    cases = []
    for font in ["仿宋", "楷体", "宋体"] + MISSING_FONTS:
        for sz in (32, 24):
            cases.append((f"{font} {sz // 2}pt", p([r(cn(len(cases)) + cn(len(cases) + 1), eastAsia=font, latin=font, sz=sz)])))
    parts, labels = _labelled(cases)
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": STYLES, "labels": labels}


SAMPLES = {
    "n1_para_misc": ("段落杂项：contextualSpacing、beforeLines、autospacing、tabs、distribute、字符缩进", para_misc_doc),
    "o1_punct_compress": ("标点压缩开 + overflowPunct/kinsoku/topLinePunct/autoSpace", punct_doc(True)),
    "o2_punct_nocompress": ("同 o1，doNotCompress", punct_doc(False)),
    "o3_punct_compress_grid": ("同 o1，docGrid lines 312", punct_doc(True, "lines")),
    "o4_punct_compress_chargrid": ("同 o1，linesAndChars charSpace -849（snapToChars）", punct_doc(True, "linesAndChars", -849)),
    "p1_rpr": ("字符属性：spacing、w、position、上下标、加粗、大字", rpr_doc),
    "q1_rare": ("fitText、ruby、noLineBreaksAfter/Before、字符网格", rare_doc),
    "q2_font_fallback": ("缺失字体替换：仿宋_GB2312、方正小标宋等", font_fallback_doc),
}
