---
name: pdf
description: "当用户需要创建、读取、分析或操作 PDF 文档时使用。触发词：PDF、pdf 文件、读取 PDF、提取 PDF、合并 PDF、PDF 转文本等。不用于 Word 文档、电子表格或演示文稿任务。"
paths:
  - "*.pdf"
progressive:
  always:
    - overview
    - pdf-read
resources:
  - path: reference.md
    role: reference
  - path: scripts/convert_pdf_to_images.py
    role: executable
  - path: scripts/extract_text.py
    role: executable
  - path: scripts/extract_tables.py
    role: executable
  - path: scripts/merge_pdfs.py
    role: executable
  - path: scripts/split_pdf.py
    role: executable
---

<!--
Adapted from the pdf skill in anthropics/skills (https://github.com/anthropics/skills/tree/main/skills/pdf),
licensed under the Apache License 2.0 (see LICENSE.txt in this directory).
Modified by StablEdge: translated into Chinese, shortened, reorganized and extended with StablEdge-specific instructions.
改写自 anthropics/skills 的 pdf 技能（Apache-2.0，见本目录 LICENSE.txt），StablEdge 做了翻译、删减、重组和补充。
-->

# PDF 处理指南

## 概览 {#overview}

本指南涵盖 PDF 的读取、创建、合并、拆分等操作。高级表格提取、水印、大文件处理等见 `reference.md`，
用 `skill(action='read_file', skill_name='pdf', path='reference.md')` 读取——它在技能目录内，
不在工作区，`text_file` 读不到。

## 快速开始：pdf_read {#pdf-read}

`pdf_read` 是读取 PDF 的首选工具。返回文本内容 + 质量 profile。

**严禁** 用 `text_file` 读 PDF — 二进制格式，会返回乱码。

### 基础用法 {#basic-read}

```
pdf_read(path="/path/to/report.pdf")
pdf_read(path="/path/to/report.pdf", pages="1-5")
```

### 采样预览（大文件 / 快速质量检查） {#sampling}

```
pdf_read(path="/path/to/large.pdf", max_chars=500)
```

`max_chars` 控制最大返回字符数，在页边界截断。截断时输出末尾会提示剩余页数和续读参数。适用于：
- 快速判断 PDF 是否乱码/扫描件
- 预览大文件结构，再决定读哪些页

### 关键词检索（超大文件定点查找） {#keyword-search}

```
pdf_read(path="/path/to/contract.pdf", query="违约金")
pdf_read(path="/path/to/contract.pdf", query="甲方", pages="1-50")
```

`query` 模式不返回全文，而是返回匹配行 ± 3 行上下文（最多 20 条匹配）。适用于：
- 100+ 页文档中查找特定条款/字段
- 配合 `pages` 缩小搜索范围
- 配合 `max_chars` 控制搜索结果总量

### 推荐使用模式 {#recommended-workflow}

面对未知 PDF 时的典型三步：

```
步骤1: pdf_read(path, max_chars=500)         → 快速采样，判断质量
步骤2: pdf_read(path, query="教育背景")       → 精准检索特定字段
步骤3: pdf_read(path, pages="45-50")          → 定点读取感兴趣的页
```

如果文本不可用（扫描件/加密/乱码），`pdf_read` 的输出会包含具体的视觉回退指令，按指令操作即可。

### 批量处理 {#batch-processing}

处理多个 PDF 时，先对 **每个文件** 调用 `pdf_read`，再按各自输出分别处理。不可看一个就决定全部走同一路径。

## 脚本工具 {#scripts}

本技能自带可直接运行的脚本。它们在**技能目录内、不在工作区**，`text_file` 和 `terminal` 都看不见。
用 `skill(action='run_script')` 交给宿主在沙箱内运行，参数逐项放进 `argv`，文件路径按工作区相对路径写：

```
skill(action_name='提取PDF文本', action='run_script', skill_name='pdf', path='scripts/extract_text.py', argv=['report.pdf', '--pages', '1-5'])
```

不要把脚本复制到工作区再用 `terminal` 执行。SSH 对话等场景下 `run_script` 会返回
`SKILL_SCRIPT_WORKSPACE_UNAVAILABLE`，这时改用 `pdf_read` 或下文的 Python 库写法。

| 脚本（`path`，后接 `argv`） | 用途 |
|------|------|
| `scripts/convert_pdf_to_images.py <pdf> [output_dir] [--dpi 150]` | PDF 转 PNG 图片 |
| `scripts/extract_text.py <pdf> [--pages 1-5]` | 提取文本 + 质量检测 |
| `scripts/extract_tables.py <pdf> [--output tables.xlsx]` | 提取表格到 xlsx |
| `scripts/merge_pdfs.py <pdf1> <pdf2> ... --output merged.pdf` | 合并多个 PDF |
| `scripts/split_pdf.py <pdf> --pages 1-3 --output part.pdf` | 按页拆分 PDF |
| `scripts/split_pdf.py <pdf> --each` | 每页一个文件 |

表中第一个路径是 `run_script` 的 `path` 参数，其余部分逐项放进 `argv`。

## Python 库 {#python-libraries}

### pypdf — 基础操作 {#pypdf}

#### 合并 PDF

```python
from pypdf import PdfWriter, PdfReader

writer = PdfWriter()
for pdf_file in ["doc1.pdf", "doc2.pdf", "doc3.pdf"]:
    reader = PdfReader(pdf_file)
    for page in reader.pages:
        writer.add_page(page)

with open("merged.pdf", "wb") as output:
    writer.write(output)
```

#### 拆分 PDF

```python
from pypdf import PdfReader, PdfWriter

reader = PdfReader("input.pdf")
for i, page in enumerate(reader.pages):
    writer = PdfWriter()
    writer.add_page(page)
    with open(f"page_{i + 1}.pdf", "wb") as output:
        writer.write(output)
```

#### 加密 PDF

```python
from pypdf import PdfReader, PdfWriter

reader = PdfReader("input.pdf")
writer = PdfWriter()
for page in reader.pages:
    writer.add_page(page)
writer.encrypt("userpassword", "ownerpassword")
with open("encrypted.pdf", "wb") as output:
    writer.write(output)
```

### pdfplumber — 文本和表格提取 {#pdfplumber}

```python
import pdfplumber

with pdfplumber.open("document.pdf") as pdf:
    for i, page in enumerate(pdf.pages):
        text = page.extract_text()
        print(text)

        tables = page.extract_tables()
        for j, table in enumerate(tables):
            print(f"Table {j + 1} on page {i + 1}:")
            for row in table:
                print(row)
```

### reportlab — 创建 PDF {#reportlab}

```python
from reportlab.lib.pagesizes import A4
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
import os
import sys

# 中文字体按平台候选，逐个尝试，第一个能注册的生效。
# reportlab 只支持 TrueType 轮廓：macOS 的 PingFang / Hiragino 多为 CFF 轮廓，会注册失败并跳到下一个。
if sys.platform == "win32":
    FONT_CANDIDATES = [os.path.join(os.environ.get("WINDIR", "C:\\Windows"), "Fonts", "msyh.ttc")]
elif sys.platform == "darwin":
    FONT_CANDIDATES = [
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/STHeiti Medium.ttc",
        "/System/Library/Fonts/STHeiti Light.ttc",
        "/System/Library/Fonts/Supplemental/Songti.ttc",
        "/Library/Fonts/Arial Unicode.ttf",
        "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    ]
else:
    FONT_CANDIDATES = [
        "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
        "/usr/share/fonts/wqy-microhei/wqy-microhei.ttc",
    ]

CJK_FONT = None
for font_path in FONT_CANDIDATES:
    if not os.path.exists(font_path):
        continue
    try:
        pdfmetrics.registerFont(TTFont("CJK", font_path))  # .ttc 默认取第 0 个子字体
        CJK_FONT = "CJK"
        break
    except Exception:
        continue

doc = SimpleDocTemplate("report.pdf", pagesize=A4)
styles = getSampleStyleSheet()
if CJK_FONT:  # 内置字体没有中文字形，不切换会显示成黑块
    for name in ("Title", "Normal"):
        styles[name].fontName = CJK_FONT
story = []
story.append(Paragraph("报告标题", styles["Title"]))
story.append(Spacer(1, 12))
story.append(Paragraph("正文内容。" * 20, styles["Normal"]))
doc.build(story)
```

**重要**：永远不要在 reportlab 中使用 Unicode 上下标字符（₀₁₂₃₄₅₆₇₈₉），内置字体不含这些字形。用 `<sub>` 和 `<super>` 标签代替。

### 渲染 PDF 为图片（扫描件/加密场景） {#render-images}

```python
import pypdfium2 as pdfium

doc = pdfium.PdfDocument("scanned.pdf")
for i, page in enumerate(doc):
    pix = page.render(scale=150 / 72).to_pil()
    pix.save(f"page_{i + 1}.png")
    print(f"已渲染: page_{i + 1}.png")
doc.close()
```

渲染后用 `view_image(paths=[...])` 查看图片内容（当前模型没有 `view_image` 时，改用 `analyze_image`）。

## 快速参考 {#quick-reference}

| 任务 | 工具/方法 | 说明 |
|------|-----------|------|
| 读取文本 | `pdf_read` | 首选，自动检测质量 |
| 快速采样 | `pdf_read(max_chars=500)` | 预览大文件/判断质量 |
| 关键词检索 | `pdf_read(query="关键词")` | 大文件定点查找 |
| 提取表格 | pdfplumber / `scripts/extract_tables.py` | `page.extract_tables()` |
| 创建 PDF | reportlab | Canvas 或 Platypus |
| 合并/拆分 | pypdf / `scripts/merge_pdfs.py` / `scripts/split_pdf.py` | 详见脚本工具 |
| 扫描件 OCR | pypdfium2 + view_image（无则 analyze_image） / `scripts/convert_pdf_to_images.py` | 渲染为图片后视觉分析 |
| 加密/解密 | pypdf | `writer.encrypt()` |
| 高级操作 | 见 `reference.md`（`skill` 的 read_file） | 水印、裁剪、大文件处理 |
