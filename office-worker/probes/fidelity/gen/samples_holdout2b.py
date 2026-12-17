"""第 2 阶段 B 批留出样例 u3 / u4：规则（B1）定稿后才生成，新写的文字，只用于验收，不回头调参。

u3：compat15、compressPunctuation、无网格；两端 / 左对齐交替，宋体 12pt / 仿宋 16pt / 黑体 14pt，部分段落带加粗短语与 eastAsia 引号。
u4：compat14、compressPunctuation、linesAndChars charSpace −512；同样的文字，换字号组合。
"""

from ooxml_body import p, r
from ooxml_package import sect, settings_xml, styles_xml

COMPAT_15 = '<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/>'
HOLDOUT_TEXT = [
    "为进一步规范校园周边交通秩序，区交通运输局联合公安、城管等部门，于本月起开展为期三个月的专项整治行动（以下简称“整治行动”）。",
    "整治行动坚持“属地管理、条块结合、标本兼治”的原则：一是清理占道经营；二是规范停车泊位；三是完善标志标线，力争做到路畅、人安、心顺。",
    "各街道要在6月15日前报送排查清单，内容包括：路段名称、存在问题、整改时限及责任人；逾期未报送的，将在全区通报。",
    "据统计，今年1至5月全区共受理群众来电2318件，办结率98.6%，满意率较去年同期提高4.2个百分点，其中“接诉即办”类诉求占比过半。",
    "会议指出，《关于加强基层应急能力建设的实施意见》（区政办发〔2025〕7号）印发以来，各单位认真落实，但仍存在演练流于形式、物资储备不足等问题。",
    "图书馆新馆面积约1.2万平方米，设有少儿阅览区、自习区和数字体验区，开馆后将实行“错峰预约、限流入馆”，读者可通过微信小程序提前预约。",
    "下一步，我们将聚焦群众“急难愁盼”，把实事办实、把好事办好；同时，主动接受社会监督，欢迎广大市民通过12345热线提出意见和建议！",
    "实验结果表明：当温度由25℃升至40℃时，样品的反应速率提高约3倍，而催化剂用量对产率的影响并不显著（P>0.05），这与文献报道基本一致。",
    "请各位老师于周五下午3:00前将期中成绩录入教务系统，并核对学生名单；如有转专业、休学等异动情况，请及时与教务处联系。",
    "本合同一式四份，甲乙双方各执两份，自双方签字盖章之日起生效；未尽事宜，由双方另行协商并签订补充协议，补充协议与本合同具有同等效力。",
    "“十五五”时期是全面建设社会主义现代化国家的关键时期，要坚持稳中求进工作总基调，统筹发展和安全，推动经济实现质的有效提升和量的合理增长。",
    "活动现场，志愿者们耐心地为居民讲解垃圾分类知识——厨余垃圾、可回收物、有害垃圾、其他垃圾分别投放到哪个桶，一目了然。",
]
FONT_SETS = {
    "u3": (("宋体", 24), ("仿宋", 32), ("黑体", 28)),
    "u4": (("仿宋", 32), ("宋体", 21), ("黑体", 24)),
}
BOLD_SPAN = 6


def holdout_doc(name: str, compat15: bool, grid: str | None, char_space: int | None):
    def build():
        parts, labels = [], []
        for i, text in enumerate(HOLDOUT_TEXT):
            for j, (font, sz) in enumerate(FONT_SETS[name]):
                jc = "both" if (i + j) % 2 == 0 else "left"
                hint = "eastAsia" if (i + j) % 3 == 0 else None
                bold = (i + j) % 4 == 1
                runs = []
                if bold:
                    runs.append(r(text[:BOLD_SPAN], eastAsia=font, latin="Times New Roman", sz=sz, b=True))
                    rest = text[BOLD_SPAN:]
                else:
                    rest = text
                runs.append(r(rest, eastAsia=font, latin="Times New Roman", sz=sz))
                if hint:
                    runs = [x.replace("<w:rFonts", f'<w:rFonts w:hint="{hint}"', 1) for x in runs]
                parts.append(p(runs, jc=jc, firstLineChars=200, firstLine=sz * 20))
                labels.append({"text": i, "font": font, "sz": sz, "jc": jc, "hint": hint or "none", "bold": bold})
        settings = settings_xml()
        if not compat15:
            settings = settings.replace(COMPAT_15, COMPAT_15.replace('w:val="15"', 'w:val="14"'))
        return {"body": "".join(parts), "final_sect": sect(grid=grid, char_space=char_space), "styles": styles_xml(sz=21),
                "settings": settings, "labels": labels}

    return build


SAMPLES = {
    "u3_holdout_c15": ("留出：compat15 无网格，新文字", holdout_doc("u3", True, None, None)),
    "u4_holdout_c14_chars": ("留出：compat14 字符网格 charSpace −512，新文字", holdout_doc("u4", False, "linesAndChars", -512)),
}
