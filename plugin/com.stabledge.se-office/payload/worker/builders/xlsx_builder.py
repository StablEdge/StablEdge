"""SE Office Excel 模板生成器（需要 openpyxl>=3.1）。

用法同 docx_builder：开发期由 plugins/tools/se_office_build.py 调 build_to()；运行期 Worker 的
template.script 把末尾 SPEC_JSON 换成规格，Agent 执行 python <脚本> <输出.xlsx> [--force]。

规格 sheets[]：name、col_widths{列:宽}、row_heights{行:高}、styles{名:样式}、ranges[[区域,样式名]]（先铺底样式）、
cells[[单元格,值,样式名?]]（值以 = 开头即公式）、merges[区域]、validations[{range,list}]、freeze、
print{orientation,fit_width,fit_height,margins_cm}。样式字段：font、size、bold、color、fill、align、valign、wrap、
border(thin/none/bottom/box)、num_format。
"""

import json
import sys
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import range_boundaries
from openpyxl.worksheet.datavalidation import DataValidation

THIN = Side(style="thin", color="808080")
MEDIUM = Side(style="medium", color="404040")
NONE = Side(style=None)


def make_border(kind):
    if kind == "thin":
        return Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
    if kind == "bottom":
        return Border(bottom=THIN)
    if kind == "bottom_medium":
        return Border(bottom=MEDIUM)
    return Border(left=NONE, right=NONE, top=NONE, bottom=NONE)


def apply(cell, style, default_font):
    cell.font = Font(
        name=style.get("font", default_font),
        size=style.get("size", 10.5),
        bold=style.get("bold", False),
        color=style.get("color", "000000"),
    )
    if style.get("fill"):
        cell.fill = PatternFill("solid", fgColor=style["fill"])
    cell.alignment = Alignment(
        horizontal=style.get("align", "left"),
        vertical=style.get("valign", "center"),
        wrap_text=style.get("wrap", False),
    )
    if "border" in style:
        cell.border = make_border(style["border"])
    if style.get("num_format"):
        cell.number_format = style["num_format"]


def build_sheet(ws, sheet, default_font):
    styles = sheet.get("styles", {})
    ws.title = sheet["name"]
    ws.sheet_view.showGridLines = sheet.get("gridlines", False)
    for col, width in sheet.get("col_widths", {}).items():
        ws.column_dimensions[col].width = width
    for row, height in sheet.get("row_heights", {}).items():
        ws.row_dimensions[int(row)].height = height
    for area, style_name in sheet.get("ranges", []):
        min_col, min_row, max_col, max_row = range_boundaries(area)
        for row in ws.iter_rows(min_row=min_row, max_row=max_row, min_col=min_col, max_col=max_col):
            for cell in row:
                apply(cell, styles[style_name], default_font)
    for entry in sheet.get("cells", []):
        ref, value = entry[0], entry[1]
        cell = ws[ref]
        cell.value = value
        if len(entry) > 2 and entry[2]:
            apply(cell, styles[entry[2]], default_font)
    for area in sheet.get("merges", []):
        ws.merge_cells(area)
    for rule in sheet.get("validations", []):
        validation = DataValidation(type="list", formula1='"' + ",".join(rule["list"]) + '"', allow_blank=True)
        validation.add(rule["range"])
        ws.add_data_validation(validation)
    if sheet.get("freeze"):
        ws.freeze_panes = sheet["freeze"]
    page = sheet.get("print", {})
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.orientation = page.get("orientation", "portrait")
    if page.get("fit_width"):
        ws.sheet_properties.pageSetUpPr.fitToPage = True
        ws.page_setup.fitToWidth = page["fit_width"]
        ws.page_setup.fitToHeight = page.get("fit_height", 0)
    margins = page.get("margins_cm")
    if margins:
        inch = 1 / 2.54
        ws.page_margins.top = margins["top"] * inch
        ws.page_margins.bottom = margins["bottom"] * inch
        ws.page_margins.left = margins["left"] * inch
        ws.page_margins.right = margins["right"] * inch
    ws.print_options.horizontalCentered = True
    if sheet.get("print_area"):
        ws.print_area = sheet["print_area"]


def build(spec):
    wb = Workbook()
    default_font = spec.get("font", "Microsoft YaHei")
    for index, sheet in enumerate(spec["sheets"]):
        ws = wb.active if index == 0 else wb.create_sheet()
        build_sheet(ws, sheet, default_font)
    wb.properties.title = spec["name"]
    wb.properties.subject = spec["description"]
    wb.properties.creator = "SE Office"
    wb.properties.category = f"SE Office / {spec['template_id']} v{spec['version']}"
    return wb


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
    if target.suffix.lower() != ".xlsx":
        sys.exit("INVALID_TARGET: output path must end with .xlsx")
    if target.exists() and "--force" not in sys.argv[2:]:
        sys.exit(f"TARGET_EXISTS: {target} already exists; pass --force to overwrite")
    build_to(spec, target)
    print(json.dumps({"ok": True, "template_id": spec["template_id"], "path": str(target.resolve()),
                      "size_bytes": target.stat().st_size}, ensure_ascii=False))


if __name__ == "__main__":
    main()
