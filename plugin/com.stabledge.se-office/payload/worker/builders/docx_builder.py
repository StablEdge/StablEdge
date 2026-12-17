"""SE Office Word 模板生成器（需要 python-docx>=1.1）。

同一份代码两种用法：
1. 开发期：plugins/tools/se_office_build.py 导入 build_to()，按 catalog.json 生成包内的 .docx。
2. 运行期：Worker 的 template.script 把本文件末尾的 SPEC_JSON 整行替换成所选模板的规格，
   Agent 写到本地后执行：python <脚本> <输出.docx> [--force]，得到与包内模板一致的文档。

规格要点（catalog.json 的 spec_notes 有完整说明）：
- styles 里 east_asia 是中日韩字体，ascii 是西文字体；line_exact_pt 固定行距，line_spacing 倍数行距；
  first_line_chars 首行缩进字符数。
- outline 按顺序生成。条目类型：title / subtitle / h1-h3 / p / p_noindent / meta / signature / note /
  blank / page_break / toc / table / rule。段落条目可带覆盖项：align、bold、size_pt、color、east_asia、
  ascii、space_before_pt、space_after_pt、indent_chars、left_indent_cm、border_bottom、tab_right_cm，
  或用 runs 写混排。
"""

import json
import sys
from pathlib import Path

from docx import Document
from docx.enum.section import WD_ORIENT
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK, WD_LINE_SPACING, WD_TAB_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

ALIGN = {
    "center": WD_ALIGN_PARAGRAPH.CENTER,
    "right": WD_ALIGN_PARAGRAPH.RIGHT,
    "left": WD_ALIGN_PARAGRAPH.LEFT,
    "justify": WD_ALIGN_PARAGRAPH.JUSTIFY,
    "distribute": WD_ALIGN_PARAGRAPH.DISTRIBUTE,
}
BLACK = RGBColor(0, 0, 0)
LANG_TAG = {"zh": "zh-CN", "ja": "ja-JP", "ko": "ko-KR", "en": "en-US"}
PARAGRAPH_KINDS = ("title", "subtitle", "h1", "h2", "h3", "p", "p_noindent", "meta", "signature", "note")


def rgb(value):
    value = value.lstrip("#")
    return RGBColor(int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16))


def set_fonts(rpr_owner, east_asia, ascii_font):
    rpr = rpr_owner.get_or_add_rPr()
    fonts = rpr.find(qn("w:rFonts"))
    if fonts is None:
        fonts = OxmlElement("w:rFonts")
        rpr.insert(0, fonts)
    for attr in ("w:ascii", "w:hAnsi", "w:cs"):
        fonts.set(qn(attr), ascii_font)
    fonts.set(qn("w:eastAsia"), east_asia)
    for attr in ("w:asciiTheme", "w:hAnsiTheme", "w:eastAsiaTheme", "w:cstheme"):
        fonts.attrib.pop(qn(attr), None)


def set_lang(rpr_owner, lang):
    rpr = rpr_owner.get_or_add_rPr()
    node = rpr.find(qn("w:lang"))
    if node is None:
        node = OxmlElement("w:lang")
        rpr.append(node)
    node.set(qn("w:val"), "en-US")
    node.set(qn("w:eastAsia"), LANG_TAG.get(lang, "zh-CN"))


def set_first_line_chars(ppr, chars):
    ind = ppr.find(qn("w:ind"))
    if ind is None:
        ind = OxmlElement("w:ind")
        ppr.append(ind)
    ind.set(qn("w:firstLineChars"), str(int(chars * 100)))
    if chars == 0:
        ind.set(qn("w:firstLine"), "0")


def set_border_bottom(ppr, color="000000", size_eighths=12, space=1):
    border = ppr.find(qn("w:pBdr"))
    if border is None:
        border = OxmlElement("w:pBdr")
        ppr.append(border)
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), str(size_eighths))
    bottom.set(qn("w:space"), str(space))
    bottom.set(qn("w:color"), color.lstrip("#"))
    border.append(bottom)


def apply_style(style, spec, lang):
    font = style.font
    font.size = Pt(spec["size_pt"])
    font.bold = bool(spec.get("bold", False))
    font.italic = False
    font.color.rgb = rgb(spec["color"]) if spec.get("color") else BLACK
    set_fonts(style.element, spec["east_asia"], spec["ascii"])
    set_lang(style.element, lang)
    pf = style.paragraph_format
    if "align" in spec:
        pf.alignment = ALIGN[spec["align"]]
    if "line_exact_pt" in spec:
        pf.line_spacing_rule = WD_LINE_SPACING.EXACTLY
        pf.line_spacing = Pt(spec["line_exact_pt"])
    elif "line_spacing" in spec:
        pf.line_spacing = spec["line_spacing"]
    pf.space_before = Pt(spec.get("space_before_pt", 0))
    pf.space_after = Pt(spec.get("space_after_pt", 0))
    if "first_line_chars" in spec:
        set_first_line_chars(style.element.get_or_add_pPr(), spec["first_line_chars"])
    elif style.name != "Normal":
        set_first_line_chars(style.element.get_or_add_pPr(), 0)
    if style.name.startswith("Heading") or style.name == "Title":
        pf.keep_with_next = True
        ppr = style.element.get_or_add_pPr()
        border = ppr.find(qn("w:pBdr"))
        if border is not None:
            ppr.remove(border)
    if spec.get("border_bottom"):
        set_border_bottom(style.element.get_or_add_pPr(), spec["border_bottom"], 8, 4)


def add_field(paragraph, instruction, placeholder=""):
    run = paragraph.add_run()
    begin = OxmlElement("w:fldChar")
    begin.set(qn("w:fldCharType"), "begin")
    begin.set(qn("w:dirty"), "true")
    run._r.append(begin)
    run = paragraph.add_run()
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = instruction
    run._r.append(instr)
    run = paragraph.add_run()
    sep = OxmlElement("w:fldChar")
    sep.set(qn("w:fldCharType"), "separate")
    run._r.append(sep)
    if placeholder:
        paragraph.add_run(placeholder)
    run = paragraph.add_run()
    end = OxmlElement("w:fldChar")
    end.set(qn("w:fldCharType"), "end")
    run._r.append(end)


def style_run(run, item, base):
    if "size_pt" in item:
        run.font.size = Pt(item["size_pt"])
    if "bold" in item:
        run.bold = bool(item["bold"])
    if item.get("color"):
        run.font.color.rgb = rgb(item["color"])
    if "east_asia" in item or "ascii" in item:
        set_fonts(run._r, item.get("east_asia", base["east_asia"]), item.get("ascii", base["ascii"]))
    if item.get("underline"):
        run.underline = True


def apply_paragraph_overrides(paragraph, item, base):
    pf = paragraph.paragraph_format
    if "align" in item:
        paragraph.alignment = ALIGN[item["align"]]
    if "space_before_pt" in item:
        pf.space_before = Pt(item["space_before_pt"])
    if "space_after_pt" in item:
        pf.space_after = Pt(item["space_after_pt"])
    if "line_exact_pt" in item:
        pf.line_spacing_rule = WD_LINE_SPACING.EXACTLY
        pf.line_spacing = Pt(item["line_exact_pt"])
    if "indent_chars" in item:
        set_first_line_chars(paragraph._p.get_or_add_pPr(), item["indent_chars"])
    if "left_indent_cm" in item:
        pf.left_indent = Cm(item["left_indent_cm"])
    if item.get("border_bottom"):
        set_border_bottom(paragraph._p.get_or_add_pPr(), item["border_bottom"], item.get("border_size", 12))
    if item.get("keep_with_next"):
        pf.keep_with_next = True
    if "tab_right_cm" in item:
        pf.tab_stops.add_tab_stop(Cm(item["tab_right_cm"]), WD_TAB_ALIGNMENT.RIGHT)
    for run in paragraph.runs:
        style_run(run, item, base)


def add_text(paragraph, item, base):
    if "runs" in item:
        for part in item["runs"]:
            run = paragraph.add_run(part.get("text", ""))
            style_run(run, part, base)
    elif item.get("text"):
        paragraph.add_run(item["text"])


def shade(cell, fill="F2F2F2"):
    tcpr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill.lstrip("#"))
    tcpr.append(shd)


def clear_borders(table):
    tblpr = table._tbl.tblPr
    borders = tblpr.find(qn("w:tblBorders"))
    if borders is None:
        borders = OxmlElement("w:tblBorders")
        tblpr.append(borders)
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        node = OxmlElement(f"w:{edge}")
        node.set(qn("w:val"), "nil")
        borders.append(node)


def fill_cell(cell, text, table_spec, bold=False, align=None):
    cell.text = ""
    lines = str(text).split("\n")
    for index, line in enumerate(lines):
        paragraph = cell.paragraphs[0] if index == 0 else cell.add_paragraph()
        paragraph.paragraph_format.first_line_indent = Cm(0)
        set_first_line_chars(paragraph._p.get_or_add_pPr(), 0)
        paragraph.paragraph_format.line_spacing = 1.0
        paragraph.paragraph_format.line_spacing_rule = WD_LINE_SPACING.SINGLE
        paragraph.paragraph_format.space_before = Pt(1)
        paragraph.paragraph_format.space_after = Pt(1)
        if align:
            paragraph.alignment = ALIGN[align]
        run = paragraph.add_run(line)
        run.font.size = Pt(table_spec["size_pt"])
        run.bold = bold
        set_fonts(run._r, table_spec["east_asia"], table_spec["ascii"])
    cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER


def add_table(doc, item, table_spec):
    rows = item["rows"]
    header = item.get("header")
    cols = len(header) if header else max(len(row) for row in rows)
    table = doc.add_table(rows=(1 if header else 0) + len(rows), cols=cols)
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.RIGHT if item.get("table_align") == "right" else WD_TABLE_ALIGNMENT.CENTER
    if item.get("borders") == "none":
        clear_borders(table)
    header_fill = item.get("header_fill", "F2F2F2")
    label_fill = item.get("label_fill", "F2F2F2")
    offset = 0
    if header:
        for index, text in enumerate(header):
            cell = table.rows[0].cells[index]
            fill_cell(cell, text, table_spec, bold=True, align="center")
            if header_fill:
                shade(cell, header_fill)
        offset = 1
    labels = set(item.get("label_columns", []))
    align = item.get("align")
    for r, row in enumerate(rows):
        for c, text in enumerate(row):
            if text is None:
                continue
            cell = table.rows[r + offset].cells[c]
            is_label = c in labels
            fill_cell(cell, text, table_spec, bold=is_label and item.get("label_bold", True), align=align)
            if is_label and label_fill and item.get("borders") != "none":
                shade(cell, label_fill)
    widths = item.get("widths_cm", [])
    if widths:
        table.autofit = False
        grid = table._tbl.tblGrid
        for col, width in zip(grid.findall(qn("w:gridCol")), widths):
            col.set(qn("w:w"), str(int(Cm(width).twips)))
        tblpr = table._tbl.tblPr
        tblw = tblpr.find(qn("w:tblW"))
        tblw.set(qn("w:type"), "dxa")
        tblw.set(qn("w:w"), str(int(sum(Cm(w).twips for w in widths))))
        for index, width in enumerate(widths):
            for row in table.rows:
                row.cells[index].width = Cm(width)
    if item.get("min_row_height_cm"):
        for row in table.rows:
            row.height = Cm(item["min_row_height_cm"])
    for key, height in item.get("row_heights_cm", {}).items():
        table.rows[int(key) + offset].height = Cm(height)
    for merge in item.get("merges", []):
        r1, c1, r2, c2 = merge[:4]
        first = table.cell(r1 + offset, c1)
        keep = first.text
        bold = c1 in labels and item.get("label_bold", True)
        merged = first.merge(table.cell(r2 + offset, c2))
        if keep:
            align = merge[4] if len(merge) > 4 else item.get("merge_align", "center")
            fill_cell(merged, keep, table_spec, bold=bold, align=align)
    if item.get("space_after", True):
        spacer = doc.add_paragraph()
        spacer.paragraph_format.space_after = Pt(0)
        spacer.paragraph_format.line_spacing = 0.6


def setup_page(doc, page):
    section = doc.sections[0]
    if page.get("size") == "Letter":
        section.page_width, section.page_height = Cm(21.59), Cm(27.94)
    else:
        section.page_width, section.page_height = Cm(21.0), Cm(29.7)
    if page.get("orientation") == "landscape":
        section.orientation = WD_ORIENT.LANDSCAPE
        section.page_width, section.page_height = section.page_height, section.page_width
    margins = page["margins_cm"]
    section.top_margin = Cm(margins["top"])
    section.bottom_margin = Cm(margins["bottom"])
    section.left_margin = Cm(margins["left"])
    section.right_margin = Cm(margins["right"])
    return section


def setup_header_footer(section, spec, normal):
    if spec.get("header_text"):
        paragraph = section.header.paragraphs[0]
        paragraph.text = spec["header_text"]
        paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
        set_first_line_chars(paragraph._p.get_or_add_pPr(), 0)
        for run in paragraph.runs:
            run.font.size = Pt(9)
            set_fonts(run._r, normal["east_asia"], normal["ascii"])
    footer = spec.get("footer")
    if footer:
        paragraph = section.footer.paragraphs[0]
        paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
        set_first_line_chars(paragraph._p.get_or_add_pPr(), 0)
        dash = footer == "page_number_dash"
        if dash:
            paragraph.add_run("— ")
        add_field(paragraph, "PAGE", "1")
        if dash:
            paragraph.add_run(" —")
        for run in paragraph.runs:
            run.font.size = Pt(14 if dash else 9)
            set_fonts(run._r, normal["east_asia"], normal["ascii"])


STYLE_OF = {"title": "Title", "subtitle": "Subtitle", "h1": "Heading 1", "h2": "Heading 2", "h3": "Heading 3"}


def build(spec):
    doc = Document()
    lang = spec.get("lang", "zh")
    styles = spec["styles"]
    for name in ("Normal", "Title", "Subtitle", "Heading 1", "Heading 2", "Heading 3"):
        apply_style(doc.styles[name], styles[name], lang)
    section = setup_page(doc, spec["page"])
    setup_header_footer(section, spec, styles["Normal"])
    core = doc.core_properties
    core.title = spec["name"]
    core.subject = spec["description"]
    core.author = "SE Office"
    core.language = LANG_TAG.get(lang, "zh-CN")
    core.category = f"SE Office / {spec['template_id']} v{spec['version']}"
    normal = styles["Normal"]
    table_spec = styles.get("Table", normal)

    for item in spec["outline"]:
        kind = item["t"]
        if kind in PARAGRAPH_KINDS:
            paragraph = doc.add_paragraph(style=STYLE_OF.get(kind))
            add_text(paragraph, item, normal)
            if kind in ("p_noindent", "meta", "signature", "note"):
                set_first_line_chars(paragraph._p.get_or_add_pPr(), 0)
            if kind == "meta":
                paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
                paragraph.paragraph_format.space_after = Pt(6)
            elif kind == "signature":
                paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
            elif kind == "note":
                paragraph.paragraph_format.space_before = Pt(12)
                for run in paragraph.runs:
                    run.font.size = Pt(9)
                    run.font.color.rgb = RGBColor(0x59, 0x59, 0x59)
            apply_paragraph_overrides(paragraph, item, normal)
        elif kind == "blank":
            paragraph = doc.add_paragraph()
            if "line_exact_pt" in item:
                apply_paragraph_overrides(paragraph, item, normal)
        elif kind == "rule":
            paragraph = doc.add_paragraph()
            set_first_line_chars(paragraph._p.get_or_add_pPr(), 0)
            paragraph.paragraph_format.line_spacing_rule = WD_LINE_SPACING.EXACTLY
            paragraph.paragraph_format.line_spacing = Pt(item.get("height_pt", 6))
            set_border_bottom(paragraph._p.get_or_add_pPr(), item.get("color", "000000"), item.get("size", 12))
            paragraph.paragraph_format.space_after = Pt(item.get("space_after_pt", 6))
        elif kind == "page_break":
            doc.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
        elif kind == "toc":
            paragraph = doc.add_paragraph()
            set_first_line_chars(paragraph._p.get_or_add_pPr(), 0)
            add_field(paragraph, 'TOC \\o "1-3" \\h \\z \\u', item.get("text", "Update field to build the TOC"))
        elif kind == "table":
            add_table(doc, item, item.get("style") and styles[item["style"]] or table_spec)
        else:
            raise ValueError(f"unknown outline type: {kind}")
    return doc


def build_to(spec, target):
    target = Path(target)
    target.parent.mkdir(parents=True, exist_ok=True)
    build(spec).save(target)
    return target


# Worker 生成脚本时把下面这一行整行替换为 SPEC_JSON = r'''{...}'''
SPEC_JSON = None  # @@SPEC_JSON@@


def main():
    if SPEC_JSON is None:
        sys.exit("SPEC_MISSING: this file is a library; get a runnable script from template.script")
    spec = json.loads(SPEC_JSON)
    target = Path(sys.argv[1] if len(sys.argv) > 1 else spec["filename"])
    if target.suffix.lower() != ".docx":
        sys.exit("INVALID_TARGET: output path must end with .docx")
    if target.exists() and "--force" not in sys.argv[2:]:
        sys.exit(f"TARGET_EXISTS: {target} already exists; pass --force to overwrite")
    build_to(spec, target)
    print(json.dumps({"ok": True, "template_id": spec["template_id"], "path": str(target.resolve()),
                      "size_bytes": target.stat().st_size}, ensure_ascii=False))


if __name__ == "__main__":
    main()
