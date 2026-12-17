"""不同来源的默认写法样例 s：Word 中文版新建风格（主题字体 + 行网格）、python-docx 默认模板。

WPS 新建的样例由 make_wps_new.py 通过 WPS COM 新建并另存（需要本机 WPS），不在这里生成。
"""

import re
import zipfile
from pathlib import Path

from corpus import cn, mixed
from ooxml_body import p, r
from ooxml_package import sect, styles_xml

THEME_FONT_ATTRS = 'w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi" w:eastAsiaTheme="minorEastAsia" w:cstheme="minorBidi"'
# Word 中文版（2016 起）的 Office 主题：正文 等线、标题 等线 Light（以 python-docx 自带主题为底改字体名，近似）。
CN_THEME_FONTS = {"majorFont": "等线 Light", "minorFont": "等线"}


def _docx_template() -> Path:
    import docx

    return Path(docx.__file__).parent / "templates" / "default.docx"


def cn_theme() -> str:
    theme = zipfile.ZipFile(_docx_template()).read("word/theme/theme1.xml").decode("utf-8")
    for block, font in CN_THEME_FONTS.items():
        def patch(m, font=font):
            body = re.sub(r'<a:latin typeface="[^"]*"', f'<a:latin typeface="{font}"', m.group(0), count=1)
            return re.sub(r'script="Hans" typeface="[^"]*"', f'script="Hans" typeface="{font}"', body)
        theme = re.sub(rf"<a:{block}>.*?</a:{block}>", patch, theme, flags=re.DOTALL)
    return theme


def word_cn_new():
    styles = re.sub(r"<w:rFonts [^>]*/>", f"<w:rFonts {THEME_FONT_ATTRS}/>", styles_xml(sz=21), count=1)
    body = [p([r("关于开展2026年度内部审计工作的通知", sz=36, b=True)], jc="center")]
    body += [p(cn(i), firstLineChars=200, firstLine=420) for i in range(8)]
    body += [p(mixed(i), firstLineChars=200, firstLine=420) for i in range(6)]
    body += [p("This paragraph is plain English text written with the theme minor font in a Chinese template, "
               "to check the Western line height rule for theme fonts.", firstLineChars=200, firstLine=420)]
    return {"body": "".join(body), "final_sect": sect(), "styles": styles, "theme": cn_theme()}


def python_docx_default(path: str) -> None:
    import docx

    d = docx.Document()
    d.add_heading("Quarterly Project Report 季度项目报告", level=1)
    for i in range(5):
        d.add_paragraph(cn(i))
        d.add_paragraph(mixed(i))
    d.add_paragraph("The default python-docx template uses theme fonts, 1.15 line spacing and 10pt space after.")
    for i in range(3):
        d.add_paragraph(f"项目符号条目 {i + 1}：{cn(i)[:30]}", style="List Bullet")
    for i in range(3):
        d.add_paragraph(f"编号条目 {i + 1}：{cn(i + 3)[:30]}", style="List Number")
    d.add_heading("附表", level=2)
    t = d.add_table(rows=4, cols=3)
    t.style = "Table Grid"
    for ri, row in enumerate(t.rows):
        for ci, c in enumerate(row.cells):
            c.text = f"第{ri + 1}行第{ci + 1}列 {cn(ri + ci)[:12]}"
    d.save(path)


SAMPLES = {
    "s1_word_cn_new": ("Word 中文版新建风格：主题字体（等线）、五号、行网格 312", word_cn_new),
}
DIRECT = {
    "s2_python_docx": ("python-docx 默认模板：Letter、1.15 倍、段后 10pt、主题字体、linePitch 无 type", python_docx_default),
}
