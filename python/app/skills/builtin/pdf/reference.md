<!--
Adapted from REFERENCE.md of the pdf skill in anthropics/skills (https://github.com/anthropics/skills/tree/main/skills/pdf),
licensed under the Apache License 2.0 (see LICENSE.txt in this directory).
Modified by StablEdge: translated into Chinese, shortened and reorganized.
改写自 anthropics/skills 的 pdf 技能 REFERENCE.md（Apache-2.0，见本目录 LICENSE.txt），StablEdge 做了翻译、删减和重组。
-->

# PDF 高级参考

本文档包含 SKILL.md 未涵盖的高级用法。

## pdfplumber 高级表格提取

### 自定义表格检测参数

```python
import pdfplumber
import pandas as pd

with pdfplumber.open("complex_table.pdf") as pdf:
    page = pdf.pages[0]

    table_settings = {
        "vertical_strategy": "lines",
        "horizontal_strategy": "lines",
        "snap_tolerance": 3,
        "intersection_tolerance": 15,
    }
    tables = page.extract_tables(table_settings)

    for table in tables:
        if table:
            df = pd.DataFrame(table[1:], columns=table[0])
            df.to_excel("extracted_tables.xlsx", index=False)
```

### 提取带坐标的文本

```python
import pdfplumber

with pdfplumber.open("document.pdf") as pdf:
    page = pdf.pages[0]

    for char in page.chars[:10]:
        print(f"'{char['text']}' at x:{char['x0']:.1f} y:{char['y0']:.1f}")

    bbox_text = page.within_bbox((100, 100, 400, 200)).extract_text()
```

## reportlab 高级功能

### 带表格的专业报告

```python
from reportlab.platypus import SimpleDocTemplate, Table, TableStyle, Paragraph
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib import colors

data = [
    ["产品", "Q1", "Q2", "Q3", "Q4"],
    ["Widget", "120", "135", "142", "158"],
    ["Gadget", "85", "92", "98", "105"],
]

doc = SimpleDocTemplate("report.pdf")
styles = getSampleStyleSheet()
elements = [Paragraph("季度销售报告", styles["Title"])]

table = Table(data)
table.setStyle(
    TableStyle(
        [
            ("BACKGROUND", (0, 0), (-1, 0), colors.grey),
            ("TEXTCOLOR", (0, 0), (-1, 0), colors.whitesmoke),
            ("ALIGN", (0, 0), (-1, -1), "CENTER"),
            ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
            ("GRID", (0, 0), (-1, -1), 1, colors.black),
            ("BACKGROUND", (0, 1), (-1, -1), colors.beige),
        ]
    )
)
elements.append(table)
doc.build(elements)
```

## 大文件处理

### 分块处理

```python
from pypdf import PdfReader, PdfWriter


def process_large_pdf(pdf_path, chunk_size=10):
    reader = PdfReader(pdf_path)
    total_pages = len(reader.pages)

    for start in range(0, total_pages, chunk_size):
        end = min(start + chunk_size, total_pages)
        writer = PdfWriter()
        for i in range(start, end):
            writer.add_page(reader.pages[i])
        with open(f"chunk_{start // chunk_size}.pdf", "wb") as f:
            writer.write(f)
```

## 加密 PDF 处理

```python
from pypdf import PdfReader

reader = PdfReader("encrypted.pdf")
if reader.is_encrypted:
    reader.decrypt("password")
text = reader.pages[0].extract_text()
```

## 添加水印

```python
from pypdf import PdfReader, PdfWriter

watermark = PdfReader("watermark.pdf").pages[0]
reader = PdfReader("document.pdf")
writer = PdfWriter()

for page in reader.pages:
    page.merge_page(watermark)
    writer.add_page(page)

with open("watermarked.pdf", "wb") as f:
    writer.write(f)
```

## 页面裁剪

```python
from pypdf import PdfReader, PdfWriter

reader = PdfReader("input.pdf")
writer = PdfWriter()

page = reader.pages[0]
page.mediabox.left = 50
page.mediabox.bottom = 50
page.mediabox.right = 550
page.mediabox.top = 750

writer.add_page(page)
with open("cropped.pdf", "wb") as f:
    writer.write(f)
```

## 批量处理

```python
import os, glob, logging
from pypdf import PdfReader, PdfWriter

logger = logging.getLogger(__name__)


def batch_extract_text(input_dir):
    for pdf_file in glob.glob(os.path.join(input_dir, "*.pdf")):
        try:
            reader = PdfReader(pdf_file)
            text = "".join(page.extract_text() for page in reader.pages)
            out = pdf_file.replace(".pdf", ".txt")
            with open(out, "w", encoding="utf-8") as f:
                f.write(text)
            logger.info("Extracted: %s", pdf_file)
        except Exception as e:
            logger.error("Failed %s: %s", pdf_file, e)
```

## 旋转页面

```python
from pypdf import PdfReader, PdfWriter

reader = PdfReader("input.pdf")
writer = PdfWriter()

page = reader.pages[0]
page.rotate(90)
writer.add_page(page)

with open("rotated.pdf", "wb") as f:
    writer.write(f)
```
