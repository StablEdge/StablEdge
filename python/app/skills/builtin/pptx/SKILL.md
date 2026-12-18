---
name: pptx
description: "当用户需要创建、读取、编辑或操作 PowerPoint 演示文稿(.pptx)时使用。触发词：PPT、PPTX、幻灯片、演示文稿、Slide、演讲稿等。不用于 Word 文档、PDF 或电子表格任务。"
progressive:
  always:
    - core-tools
---

# PowerPoint 演示文稿 (.pptx) 操作技能

## 核心工具 {#core-tools}

既有 `.pptx` 文件的读取、编辑和写回优先使用 `office` 工具：`office(action="read_content", path=...)` 读取文字，`office(action="inspect_layout", path=...)` 读取结构摘要，`office(action="apply_changes", kind="pptx", path=..., action_name=..., change_set=...)` 提交语义 ChangeSet，由 Host 管理的 office-worker 在 OOXML 层确定性落地。不要直接手写 OOXML XML。

python-pptx 不是兜底：新建演示文稿、添加幻灯片、插入图片都必须用 `terminal` 运行 python-pptx 脚本（见下文）；`apply_changes` 只用于修改已有幻灯片中的内容。

## 创建演示文稿 {#create}

```python
from pptx import Presentation
from pptx.util import Inches, Pt, Emu
from pptx.enum.text import PP_ALIGN
from pptx.dml.color import RGBColor

prs = Presentation()

# 标题幻灯片
slide_layout = prs.slide_layouts[0]  # Title Slide
slide = prs.slides.add_slide(slide_layout)
slide.shapes.title.text = "演示标题"
slide.placeholders[1].text = "副标题内容"

# 内容幻灯片
slide_layout = prs.slide_layouts[1]  # Title and Content
slide = prs.slides.add_slide(slide_layout)
slide.shapes.title.text = "第一节"
body = slide.placeholders[1]
tf = body.text_frame
tf.text = "要点一"
p = tf.add_paragraph()
p.text = "要点二"
p.level = 1

# 空白幻灯片 + 自定义形状
slide_layout = prs.slide_layouts[6]  # Blank
slide = prs.slides.add_slide(slide_layout)
from pptx.util import Inches

txBox = slide.shapes.add_textbox(Inches(1), Inches(1), Inches(8), Inches(1))
tf = txBox.text_frame
tf.text = "自定义文本框"
tf.paragraphs[0].font.size = Pt(24)
tf.paragraphs[0].font.bold = True

# 添加表格
slide_layout = prs.slide_layouts[6]
slide = prs.slides.add_slide(slide_layout)
table = slide.shapes.add_table(3, 4, Inches(1), Inches(1.5), Inches(8), Inches(3)).table
table.cell(0, 0).text = "标题"

prs.save("output.pptx")
print("演示文稿已保存: output.pptx")
```

## 读取演示文稿 {#read}

```python
from pptx import Presentation

prs = Presentation("input.pptx")

for i, slide in enumerate(prs.slides):
    print(f"\n--- 幻灯片 {i + 1} ---")
    for shape in slide.shapes:
        if shape.has_text_frame:
            for para in shape.text_frame.paragraphs:
                print(para.text)
        if shape.has_table:
            for row in shape.table.rows:
                print([cell.text for cell in row.cells])
```

## 编辑演示文稿 {#edit}

```python
from pptx import Presentation

prs = Presentation("input.pptx")

# 修改第一张幻灯片标题
slide = prs.slides[0]
if slide.shapes.title:
    slide.shapes.title.text = "新标题"

prs.save("output.pptx")
```

## 最佳实践 {#best-practices}

1. **布局选择** — `slide_layouts[0]` 标题页, `[1]` 标题+内容, `[5]` 仅标题, `[6]` 空白。
2. **尺寸单位** — 统一使用 `Inches()` 或 `Cm()` 定位元素。
3. **图片插入** — `slide.shapes.add_picture(path, left, top, width)`，注意图片路径需绝对路径。
4. **保留模板** — 编辑现有 PPT 时，从原文件读取并修改，保留主题和母版。
5. **文件验证** — 保存后验证文件存在且大小合理。
