---
name: docx
description: "当用户需要创建、读取、编辑或操作 Word 文档(.docx)时使用。触发词：Word 文档、.docx、报告、备忘录、信函、合同、简历等。不用于 PDF、电子表格或演示文稿任务。"
progressive:
  always:
    - core-tools
---

# Word 文档 (.docx) 操作技能

## 核心工具 {#core-tools}

既有 `.docx` 文件的读取、编辑和写回优先使用 `office` 工具：`office(action="read_content", path=...)` 读取正文，`office(action="inspect_layout", path=...)` 读取版式模型摘要，`office(action="apply_changes", kind="docx", path=..., action_name=..., change_set=...)` 提交语义 ChangeSet，由 Host 管理的 office-worker 在 OOXML 层确定性落地。不要直接手写 OOXML XML。

从零新建文档用 `terminal` 运行 python-docx 脚本（见下文「创建文档」）。`apply_changes` 只用于修改已有段落：`office(action="create_blank")` 生成的空白文档里没有可替换的段落，不能靠它先建空白再用 `apply_changes` 写入内容。

修改 Word 文档前后可显式调用 `office` 的 `checkpoint` / `list_versions` / `restore_version` 创建、查询、恢复版本；即使忘记调用，工具执行层也会兜底记录。

用 `terminal` 运行 python-docx 脚本（新建文档及 `office` 暂不支持的场景）时，同样必须遵守工具确认和版本记录要求。

## 创建文档 {#create}

```python
from docx import Document
from docx.shared import Inches, Pt, Cm
from docx.enum.text import WD_ALIGN_PARAGRAPH

doc = Document()

# 标题
doc.add_heading("文档标题", level=0)

# 正文段落
p = doc.add_paragraph("正文内容")
p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY

# 带格式的文本
p = doc.add_paragraph()
run = p.add_run("加粗文本")
run.bold = True
run = p.add_run(" 和 ")
run = p.add_run("斜体文本")
run.italic = True

# 表格
table = doc.add_table(rows=3, cols=3, style="Table Grid")
table.cell(0, 0).text = "标题1"

# 图片
# doc.add_picture('image.png', width=Inches(4))

doc.save("output.docx")
print("文档已保存: output.docx")
```

## 读取文档 {#read}

```python
from docx import Document

doc = Document("input.docx")

# 读取所有段落
for para in doc.paragraphs:
    print(f"[{para.style.name}] {para.text}")

# 读取表格
for table in doc.tables:
    for row in table.rows:
        print([cell.text for cell in row.cells])
```

## 编辑文档 {#edit}

```python
from docx import Document

doc = Document("input.docx")

# 修改段落
for para in doc.paragraphs:
    if "旧文本" in para.text:
        for run in para.runs:
            run.text = run.text.replace("旧文本", "新文本")

doc.save("output.docx")
```

## 最佳实践 {#best-practices}

1. **始终使用绝对路径** — 保存和读取文件时使用完整路径。
2. **编码安全** — python-docx 默认处理 UTF-8，中文内容无需额外处理。
3. **保留格式** — 编辑现有文档时，通过 `run` 级别操作以保留原有格式。
4. **先读后写** — 修改文档前先读取确认内容，避免覆盖重要数据。
5. **文件验证** — 保存后用 `os.path.exists()` 和 `os.path.getsize()` 验证输出。
