"""阶段 2A 自造样例：字符单位缩进（v*）与新标点 / 中西文间距样例（u*，用于断行规则的留出验证）。

v*：每段只变一个维度——文档默认字号 D（docDefaults）、Normal 样式字号、本段 run 字号 P、段落标记字号、
缩进写法（leftChars / firstLineChars / hangingChars 与 twips 混用、显式 0 字符）、节页边距、字符网格。
段首加「第 N 段」前缀保证同文档内段落文字唯一（对照台按文字哈希对齐 WPS 段落）；全部左对齐、无编号。
u*：标点与中西文混排新文字（不与调规则用的 o1–o4 / a1 / a5 / b1 重复），字体 × 字号 × 对齐 × 压缩开关。
"""

from corpus import cn
from ooxml_body import p
from ooxml_package import sect, settings_xml, styles_xml

FONTS = (("宋体", "Times New Roman"), ("黑体", "Arial"))
PARA_SIZES = (21, 32, 44)
# 缩进写法：(标签, ind 参数)。twips 值按 Word 实际写法给（与字符值不一致也照写，验证字符值优先）。
COMBOS = (
    ("firstLineChars200", {"firstLineChars": 200, "firstLine": 480}),
    ("leftChars200", {"leftChars": 200, "left": 420}),
    ("leftChars200 hangingChars200", {"leftChars": 200, "left": 420, "hangingChars": 200, "hanging": 420}),
    ("left840 hangingChars150", {"left": 840, "hangingChars": 150, "hanging": 315}),
    ("leftChars300 firstLine480", {"leftChars": 300, "left": 630, "firstLine": 480}),
    ("left840 leftChars0 firstLine480 firstLineChars0", {"left": 840, "leftChars": 0, "firstLine": 480, "firstLineChars": 0}),
)
DIGITS = "零一二三四五六七八九"


def cn_number(n: int) -> str:
    """1–99 的中文数字（十一、二十、三十五）。"""
    tens, ones = divmod(n, 10)
    if tens == 0:
        return DIGITS[ones]
    head = "" if tens == 1 else DIGITS[tens]
    return head + "十" + (DIGITS[ones] if ones else "")


def _size_mark(sz: int) -> str:
    return f'<w:sz w:val="{sz}"/><w:szCs w:val="{sz}"/>'


def _normal_with_size(styles: str, sz: int) -> str:
    """给 Normal 样式加 rPr 字号（docDefaults 字号不变）。"""
    anchor = '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:pPr>'
    start = styles.index(anchor)
    end = styles.index("</w:pPr></w:style>", start) + len("</w:pPr>")
    return styles[:end] + f"<w:rPr>{_size_mark(sz)}</w:rPr>" + styles[end:]


def _indent_paras(counter: list[int], fonts, sizes, marks, combos=COMBOS, base: dict | None = None):
    parts, labels = [], []
    for ea, latin in fonts:
        for sz in sizes:
            for mark in marks:
                for case, ind in combos:
                    counter[0] += 1
                    n = counter[0]
                    text = f"第{cn_number(n)}段" + cn(n)
                    kw = {"eastAsia": ea, "latin": latin, "sz": sz, "jc": "left", **ind}
                    if mark:
                        kw["mark"] = _size_mark(sz)
                    parts.append(p(text, **kw))
                    labels.append({**(base or {}), "case": case, "font": ea, "paraSz": sz, "markSz": sz if mark else None})
    return parts, labels


def indent_doc(default_sz: int, normal_sz: int | None = None, grid: str | None = None, char_space: int | None = None):
    def build():
        styles = styles_xml(sz=default_sz)
        if normal_sz:
            styles = _normal_with_size(styles, normal_sz)
        base = {"defaultSz": default_sz, "normalSz": normal_sz}
        if grid:
            parts, labels = _indent_paras([0], FONTS[:1], (21, 32), (False,), base=base)
        else:
            parts, labels = _indent_paras([0], FONTS, PARA_SIZES, (False, True), base=base)
        return {"body": "".join(parts), "final_sect": sect(grid=grid, char_space=char_space), "styles": styles, "labels": labels}

    return build


def _with_body_style(styles: str, sz: int) -> str:
    """加一个基于 Normal、字号 sz 的段落样式 IndentBody。"""
    style = (f'<w:style w:type="paragraph" w:customStyle="1" w:styleId="IndentBody"><w:name w:val="Indent Body"/>'
             f'<w:basedOn w:val="Normal"/><w:qFormat/><w:rPr>{_size_mark(sz)}</w:rPr></w:style>')
    return styles.replace("</w:styles>", style + "</w:styles>")


def indent_pstyle_doc():
    """段落样式字号（28 = 14pt）≠ Normal（21）≠ 本段 run 字号：区分「Normal 字号」与「本段样式链字号」。"""
    parts, labels = _indent_paras([0], FONTS, (21, 32), (False,), base={"defaultSz": 21, "normalSz": 21, "styleSz": 28})
    parts = [x.replace("<w:pPr>", '<w:pPr><w:pStyle w:val="IndentBody"/>', 1) for x in parts]
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": _with_body_style(styles_xml(sz=21), 28),
            "labels": labels}


# 三节：页边距不同（左 1800/1000/2600，右 1800/2200/1000），验证缩进量相对本节版心、不受首节页边距影响。
SECTION_MARGINS = ((1800, 1800), (1000, 2200), (2600, 1000))


def indent_sections_doc():
    counter, parts, labels = [0], [], []
    for k, (left, right) in enumerate(SECTION_MARGINS):
        sec_parts, sec_labels = _indent_paras(counter, FONTS[:1], (21, 32), (False,), base={"defaultSz": 21, "section": k})
        last = k == len(SECTION_MARGINS) - 1
        if not last:
            # 节属性写在本节最后一段的 pPr 里（不额外占段落）。
            sec_parts[-1] = sec_parts[-1].replace("</w:pPr>", sect(grid=None, left=left, right=right, last=False) + "</w:pPr>", 1)
        parts += sec_parts
        labels += sec_labels
    final = sect(grid=None, left=SECTION_MARGINS[-1][0], right=SECTION_MARGINS[-1][1])
    return {"body": "".join(parts), "final_sect": final, "styles": styles_xml(sz=21), "labels": labels}


PUNCT_NEW = [
    "关于做好2027年度预算编制工作的通知（征求意见稿）：各单位要按照“统筹兼顾、突出重点、量力而行”的原则，于12月5日前完成初稿；逾期未报的，视为无调整需求。",
    "经核查，该项目实际完成投资3,456.78万元，较批复概算（3,600万元）节约4.0%；其中，土建工程1,820万元、设备购置1,105万元、其他费用531.78万元。",
    "《网络安全法》《数据安全法》《个人信息保护法》相继施行后，企业应当建立健全数据分类分级制度，明确“谁收集、谁负责；谁使用、谁负责”的责任链条。",
    "请于本周五（11月21日）17:00前，将签字盖章后的《承诺书》扫描件（PDF格式，不超过5MB）发送至指定邮箱，并在邮件主题中注明“单位名称＋联系人＋电话”。",
    "会议指出：一要提高站位，切实增强责任感、紧迫感；二要突出重点，抓住关键环节、关键岗位；三要强化督导，做到早部署、早检查、早见效！",
    "系统升级后支持Windows、macOS和Linux三大平台，单机并发由200提升至1,500，平均响应时间从320ms降至85ms（降幅约73%），详见附件1、附件2。",
    "“十五五”时期，要以新型工业化为主线——推进产业基础高级化、产业链现代化——加快构建以先进制造业为骨干的现代化产业体系。",
    "甲方（采购人）：某某市人民医院；乙方（供应商）：某某医疗科技有限公司。双方经友好协商，就“医用耗材集中配送服务”项目达成如下协议。",
]
PUNCT_SIZES = (24, 32)
PUNCT_ALIGNS = ("both", "left")


def punct_new_doc(compress: bool):
    def build():
        parts, labels, n = [], [], 0
        for ea, latin in FONTS:
            for sz in PUNCT_SIZES:
                for jc in PUNCT_ALIGNS:
                    for t, text in enumerate(PUNCT_NEW):
                        n += 1
                        parts.append(p(f"第{cn_number(n)}段：" + text, eastAsia=ea, latin=latin, sz=sz, jc=jc,
                                       firstLineChars=200, firstLine=sz * 20))
                        labels.append({"case": f"text#{t}", "font": ea, "paraSz": sz, "jc": jc})
        settings = settings_xml()
        if not compress:
            settings = settings.replace('<w:characterSpacingControl w:val="compressPunctuation"/>',
                                        '<w:characterSpacingControl w:val="doNotCompress"/>')
        return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "settings": settings,
                "labels": labels}

    return build


SAMPLES = {
    "v1_indent_def21": ("字符缩进：docDefaults 10.5pt × 本段 10.5/16/22pt × 段落标记字号 × 6 种写法 × 宋体/黑体", indent_doc(21)),
    "v2_indent_def24": ("同 v1，docDefaults 12pt（与本段字号都不相等）", indent_doc(24)),
    "v3_indent_normal32": ("同 v1，docDefaults 10.5pt、Normal 样式 16pt", indent_doc(21, normal_sz=32)),
    "v4_indent_sections": ("字符缩进 × 三节不同页边距（左 1800/1000/2600）", indent_sections_doc),
    "v5_indent_chargrid": ("字符缩进 × linesAndChars charSpace 2048（字符网格 11pt）", indent_doc(21, grid="linesAndChars", char_space=2048)),
    "v6_indent_pstyle": ("字符缩进 × 段落样式字号 14pt（Normal 10.5pt、本段 10.5/16pt）", indent_pstyle_doc),
    "u1_punct_new_compress": ("新标点 / 中西文混排文字 × 宋体黑体 × 12/16pt × 两端/左对齐，compressPunctuation", punct_new_doc(True)),
    "u2_punct_new_nocompress": ("同 u1，doNotCompress", punct_new_doc(False)),
}
