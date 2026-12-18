---
name: xlsx
description: "当用户需要创建、读取、编辑或操作 Excel 电子表格(.xlsx/.xls/.csv)时使用。触发词：Excel、表格、电子表格、xlsx、xls、csv、数据表、工作簿、工作表、数据分析等。不用于 Word 文档、PDF 或演示文稿任务。"
progressive:
  always:
    - mandatory-rules
    - core-tools
---

# Excel 电子表格 (.xlsx) 操作技能

## 强制规则 {#mandatory-rules}

Excel / CSV 的库选用见通用文件规则中的「表格处理规则」，必须遵守。

## 核心工具 {#core-tools}

读取 xlsx 内容可直接用 `office(action="read_content", path=...)`。创建和编辑使用 `terminal` 运行 Python（如 `python script.py`）。核心依赖库：`openpyxl`（xlsx）、内置 `csv` 模块（csv），运行时已预装。

## 创建电子表格 {#create}

```python
from openpyxl import Workbook
from openpyxl.styles import Font, Alignment, PatternFill, Border, Side
from openpyxl.utils import get_column_letter

wb = Workbook()
ws = wb.active
ws.title = "数据表"

# 表头
headers = ["姓名", "部门", "金额", "日期"]
header_font = Font(bold=True, size=12)
header_fill = PatternFill(start_color="4472C4", end_color="4472C4", fill_type="solid")
header_font_white = Font(bold=True, size=12, color="FFFFFF")

for col, header in enumerate(headers, 1):
    cell = ws.cell(row=1, column=col, value=header)
    cell.font = header_font_white
    cell.fill = header_fill
    cell.alignment = Alignment(horizontal="center")

# 数据行
data = [
    ["张三", "销售部", 15000, "2026-01-15"],
    ["李四", "技术部", 18000, "2026-01-15"],
    ["王五", "市场部", 12000, "2026-01-15"],
]
for row_idx, row_data in enumerate(data, 2):
    for col_idx, value in enumerate(row_data, 1):
        ws.cell(row=row_idx, column=col_idx, value=value)

# 列宽自适应
for col in range(1, len(headers) + 1):
    ws.column_dimensions[get_column_letter(col)].width = 15

# 公式
ws.cell(row=len(data) + 2, column=3, value=f"=SUM(C2:C{len(data) + 1})")
ws.cell(row=len(data) + 2, column=2, value="合计")

wb.save("output.xlsx")
print("电子表格已保存: output.xlsx")
```

## 读取电子表格 {#read}

```python
from openpyxl import load_workbook

wb = load_workbook("input.xlsx", data_only=True)
ws = wb.active

print(f"工作表: {ws.title}, 行数: {ws.max_row}, 列数: {ws.max_column}")

for row in ws.iter_rows(min_row=1, max_row=ws.max_row, values_only=True):
    print(row)
```

## 读取 CSV {#read-csv}

```python
import csv

with open("input.csv", "r", encoding="utf-8") as f:
    reader = csv.reader(f)
    for row in reader:
        print(row)
```

## 编辑电子表格 {#edit}

```python
from openpyxl import load_workbook

wb = load_workbook("input.xlsx")
ws = wb.active

# 修改单元格
ws["A1"] = "新值"
ws.cell(row=2, column=3, value=99999)

# 插入行
ws.insert_rows(2)

# 删除行
ws.delete_rows(5)

wb.save("output.xlsx")
```

## 数据分析 {#analysis}

```python
from openpyxl import load_workbook

wb = load_workbook("input.xlsx", data_only=True)
ws = wb.active

# 收集一列数据
values = []
for row in ws.iter_rows(min_row=2, min_col=3, max_col=3, values_only=True):
    if row[0] is not None:
        values.append(float(row[0]))

print(f"总计: {sum(values)}")
print(f"平均: {sum(values) / len(values):.2f}")
print(f"最大: {max(values)}")
print(f"最小: {min(values)}")
```

## 最佳实践 {#best-practices}

1. **使用绝对路径** — 文件读写始终使用完整路径。
2. **data_only=True** — 读取时使用此参数获取公式计算结果（而非公式字符串）。
3. **编码处理** — CSV 文件注意指定 `encoding='utf-8'` 或 `encoding='gbk'`（中文 Windows）。
4. **大文件优化** — 超过 10 万行的文件使用 `openpyxl` 的 `read_only=True` 模式。
5. **公式保留** — 编辑时不使用 `data_only=True`，以保留原有公式。
