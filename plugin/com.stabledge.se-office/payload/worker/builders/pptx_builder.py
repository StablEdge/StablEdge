"""SE Office PPT 模板生成器（需要 python-pptx>=0.6.21）。

用法同 docx_builder：开发期由 plugins/tools/se_office_build.py 调 build_to()；运行期 Worker 的
template.script 把末尾 SPEC_JSON 换成规格，Agent 执行 python <脚本> <输出.pptx> [--force]。

规格：theme{accent, accent2, dark, light, muted, font_ea, font_latin}、footer、slides[]。
slides[].kind：cover(title, subtitle, meta) / agenda(title, items) / kpi(title, kpis[[值,说明,变化]]) /
chart(title, categories, series[[名称,[数值]]], chart_type column|line, notes[]) / bullets(title, bullets[]) /
table(title, header, rows) / plan(title, steps[[时间,事项]]) / closing(title, subtitle) /
section(number, title, subtitle) / cards(title, cards[[标题,说明]] 2–4 张) /
compare(title, left{head, items[]}, right{head, items[]})。
theme.cover = split（默认，左侧色块）| band（上方通栏色块）。
"""

import json
import sys
from pathlib import Path

from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE, XL_LEGEND_POSITION
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.oxml.ns import qn
from pptx.util import Emu, Pt

W, H = Emu(12192000), Emu(6858000)  # 16:9，13.333 x 7.5 英寸
CM = 360000


def rgb(value):
    return RGBColor.from_string(value.lstrip("#").upper())


class Deck:
    def __init__(self, spec):
        self.spec = spec
        self.theme = spec["theme"]
        self.prs = Presentation()
        self.prs.slide_width, self.prs.slide_height = W, H
        self.blank = self.prs.slide_layouts[6]
        self.page = 0

    # ---------- 基础 ----------
    def font(self, run, size, color=None, bold=False):
        theme = self.theme
        run.font.size = Pt(size)
        run.font.bold = bold
        run.font.name = theme["font_latin"]
        rpr = run._r.get_or_add_rPr()
        for tag in ("a:ea", "a:cs"):
            node = rpr.find(qn(tag))
            if node is None:
                node = rpr.makeelement(qn(tag), {})
                rpr.append(node)
            node.set("typeface", theme["font_ea"])
        run.font.color.rgb = rgb(color or theme["dark"])

    def text(self, slide, x, y, w, h, lines, size=18, color=None, bold=False, align="left", anchor="top",
             spacing=1.15):
        box = slide.shapes.add_textbox(Emu(x), Emu(y), Emu(w), Emu(h))
        frame = box.text_frame
        frame.word_wrap = True
        frame.margin_left = frame.margin_right = Emu(0)
        frame.margin_top = frame.margin_bottom = Emu(0)
        frame.vertical_anchor = {"top": MSO_ANCHOR.TOP, "middle": MSO_ANCHOR.MIDDLE, "bottom": MSO_ANCHOR.BOTTOM}[anchor]
        if isinstance(lines, str):
            lines = lines.split("\n")
        for index, line in enumerate(lines):
            paragraph = frame.paragraphs[0] if index == 0 else frame.add_paragraph()
            paragraph.alignment = {"left": PP_ALIGN.LEFT, "center": PP_ALIGN.CENTER, "right": PP_ALIGN.RIGHT}[align]
            paragraph.line_spacing = spacing
            run = paragraph.add_run()
            run.text = line
            self.font(run, size, color, bold)
        return box

    def rect(self, slide, x, y, w, h, fill, shape=MSO_SHAPE.RECTANGLE):
        item = slide.shapes.add_shape(shape, Emu(x), Emu(y), Emu(w), Emu(h))
        item.fill.solid()
        item.fill.fore_color.rgb = rgb(fill)
        item.line.fill.background()
        item.shadow.inherit = False
        return item

    def new_slide(self, title=None):
        slide = self.prs.slides.add_slide(self.blank)
        self.page += 1
        theme = self.theme
        if title is not None:
            self.rect(slide, 0, 0, W, int(0.12 * CM), theme["accent"])
            self.rect(slide, int(1.6 * CM), int(1.35 * CM), int(0.22 * CM), int(1.1 * CM), theme["accent"])
            self.text(slide, int(2.1 * CM), int(1.2 * CM), int(28 * CM), int(1.4 * CM), title, 28, theme["dark"],
                      True, anchor="middle")
            footer = self.spec.get("footer", "")
            self.text(slide, int(1.6 * CM), H - int(1.2 * CM), int(20 * CM), int(0.6 * CM), footer, 10, theme["muted"])
            self.text(slide, W - int(3.6 * CM), H - int(1.2 * CM), int(2 * CM), int(0.6 * CM), str(self.page), 10,
                      theme["muted"], align="right")
        return slide

    # ---------- 版式 ----------
    def cover(self, s):
        theme = self.theme
        if theme.get("cover") == "band":
            return self.cover_band(s)
        slide = self.new_slide()
        self.rect(slide, 0, 0, W, H, theme["light"])
        self.rect(slide, 0, 0, int(11.5 * CM), H, theme["accent"])
        self.rect(slide, int(11.5 * CM), 0, int(0.35 * CM), H, theme["accent2"])
        self.text(slide, int(1.6 * CM), int(2.2 * CM), int(8.5 * CM), int(1 * CM), s.get("kicker", ""), 14, "FFFFFF")
        if s.get("badge"):
            self.rect(slide, int(1.6 * CM), int(11.2 * CM), int(2.4 * CM), int(0.16 * CM), theme["accent2"])
            self.text(slide, int(1.6 * CM), int(11.8 * CM), int(9.5 * CM), int(3.2 * CM), s["badge"], 66, "FFFFFF",
                      True)
        self.text(slide, int(14 * CM), int(5.2 * CM), int(17.5 * CM), int(3.6 * CM), s["title"], 40, theme["dark"], True,
                  anchor="bottom")
        self.text(slide, int(14 * CM), int(9.2 * CM), int(17.5 * CM), int(1.2 * CM), s.get("subtitle", ""), 20,
                  theme["accent"])
        self.text(slide, int(14 * CM), int(14.2 * CM), int(17.5 * CM), int(2 * CM), s.get("meta", []), 14, theme["muted"])

    def cover_band(self, s):
        theme = self.theme
        slide = self.new_slide()
        self.rect(slide, 0, 0, W, H, "FFFFFF")
        self.rect(slide, 0, 0, W, int(11.4 * CM), theme["accent"])
        self.rect(slide, int(2.4 * CM), int(11.4 * CM), int(4 * CM), int(0.3 * CM), theme["accent2"])
        self.text(slide, int(2.4 * CM), int(2.2 * CM), int(29 * CM), int(1 * CM), s.get("kicker", ""), 14, "FFFFFF")
        title = s["title"] if not s.get("badge") else f"{s['badge']}  {s['title']}"
        self.text(slide, int(2.4 * CM), int(3.6 * CM), int(29 * CM), int(5.2 * CM), title, 40, "FFFFFF", True,
                  anchor="bottom")
        self.text(slide, int(2.4 * CM), int(9.2 * CM), int(29 * CM), int(1.2 * CM), s.get("subtitle", ""), 20,
                  theme["light"])
        self.text(slide, int(2.4 * CM), int(13 * CM), int(29 * CM), int(3 * CM), s.get("meta", []), 14, theme["muted"])

    def section(self, s):
        theme = self.theme
        slide = self.new_slide()
        self.rect(slide, 0, 0, W, H, theme["light"])
        self.rect(slide, 0, 0, int(0.5 * CM), H, theme["accent"])
        self.text(slide, int(3 * CM), int(4.2 * CM), int(8 * CM), int(4.4 * CM), s.get("number", ""), 96,
                  theme["accent"], True, anchor="bottom")
        self.rect(slide, int(3 * CM), int(9.2 * CM), int(3 * CM), int(0.2 * CM), theme["accent2"])
        self.text(slide, int(3 * CM), int(9.9 * CM), int(28 * CM), int(1.8 * CM), s["title"], 34, theme["dark"], True)
        self.text(slide, int(3 * CM), int(12 * CM), int(28 * CM), int(1.2 * CM), s.get("subtitle", ""), 16,
                  theme["muted"])

    def cards(self, s):
        theme = self.theme
        slide = self.new_slide(s["title"])
        cards = s["cards"]
        gap = int(0.8 * CM)
        left = int(1.6 * CM)
        width = (W - 2 * left - gap * (len(cards) - 1)) // len(cards)
        for index, (head, body) in enumerate(cards):
            x = left + index * (width + gap)
            self.rect(slide, x, int(4.2 * CM), width, int(10.4 * CM), theme["light"])
            self.rect(slide, x + int(0.8 * CM), int(5 * CM), int(1.5 * CM), int(1.5 * CM), theme["accent"],
                      MSO_SHAPE.OVAL)
            self.text(slide, x + int(0.8 * CM), int(5 * CM), int(1.5 * CM), int(1.5 * CM), str(index + 1), 18,
                      "FFFFFF", True, "center", "middle")
            self.text(slide, x + int(0.8 * CM), int(7.1 * CM), width - int(1.6 * CM), int(1.6 * CM), head, 19,
                      theme["dark"], True)
            self.text(slide, x + int(0.8 * CM), int(8.9 * CM), width - int(1.6 * CM), int(5.2 * CM), body, 14,
                      theme["muted"], spacing=1.35)

    def compare(self, s):
        theme = self.theme
        slide = self.new_slide(s["title"])
        left = int(1.6 * CM)
        gap = int(1 * CM)
        width = (W - 2 * left - gap) // 2
        for index, (side, fill) in enumerate(((s["left"], theme["muted"]), (s["right"], theme["accent"]))):
            x = left + index * (width + gap)
            self.rect(slide, x, int(4 * CM), width, int(1.6 * CM), fill)
            self.text(slide, x + int(0.8 * CM), int(4 * CM), width - int(1.6 * CM), int(1.6 * CM), side["head"], 20,
                      "FFFFFF", True, anchor="middle")
            self.rect(slide, x, int(5.6 * CM), width, int(9.2 * CM), theme["light"])
            lines = [f"• {item}" for item in side["items"]]
            self.text(slide, x + int(0.8 * CM), int(6.3 * CM), width - int(1.6 * CM), int(8 * CM), lines, 16,
                      theme["dark"], spacing=1.5)

    def agenda(self, s):
        theme = self.theme
        slide = self.new_slide(s["title"])
        items = s["items"]
        top = int(4 * CM)
        step = int(min(2.4, 11.5 / max(1, len(items))) * CM)
        for index, item in enumerate(items):
            y = top + index * step
            self.rect(slide, int(3 * CM), y, int(1.6 * CM), int(1.6 * CM), theme["accent"], MSO_SHAPE.OVAL)
            self.text(slide, int(3 * CM), y, int(1.6 * CM), int(1.6 * CM), f"{index + 1:02d}", 16, "FFFFFF", True,
                      "center", "middle")
            self.text(slide, int(5.4 * CM), y, int(24 * CM), int(1.6 * CM), item, 22, theme["dark"], anchor="middle")

    def kpi(self, s):
        theme = self.theme
        slide = self.new_slide(s["title"])
        kpis = s["kpis"]
        gap = int(0.8 * CM)
        left = int(1.6 * CM)
        width = (W - 2 * left - gap * (len(kpis) - 1)) // len(kpis)
        for index, (value, label, delta) in enumerate(kpis):
            x = left + index * (width + gap)
            self.rect(slide, x, int(4.6 * CM), width, int(7.2 * CM), theme["light"])
            self.rect(slide, x, int(4.6 * CM), width, int(0.18 * CM), theme["accent"])
            self.text(slide, x, int(5.8 * CM), width, int(2.4 * CM), value, 40, theme["accent"], True, "center", "middle")
            self.text(slide, x, int(8.4 * CM), width, int(1 * CM), label, 16, theme["dark"], align="center")
            self.text(slide, x, int(9.7 * CM), width, int(1 * CM), delta, 13, theme["muted"], align="center")
        if s.get("note"):
            self.text(slide, left, int(13.2 * CM), W - 2 * left, int(1.2 * CM), s["note"], 14, theme["muted"])

    def chart(self, s):
        theme = self.theme
        slide = self.new_slide(s["title"])
        data = CategoryChartData()
        data.categories = s["categories"]
        for name, values in s["series"]:
            data.add_series(name, values)
        kind = XL_CHART_TYPE.LINE_MARKERS if s.get("chart_type") == "line" else XL_CHART_TYPE.COLUMN_CLUSTERED
        frame = slide.shapes.add_chart(kind, Emu(int(1.6 * CM)), Emu(int(3.6 * CM)), Emu(int(19.5 * CM)),
                                       Emu(int(11.8 * CM)), data)
        chart = frame.chart
        chart.has_legend = len(s["series"]) > 1
        if chart.has_legend:
            chart.legend.position = XL_LEGEND_POSITION.TOP
            chart.legend.include_in_layout = False
            chart.legend.font.size = Pt(12)
        colors = [theme["accent"], theme["accent2"], theme["muted"]]
        for index, series in enumerate(chart.series):
            fill = colors[index % len(colors)]
            if kind == XL_CHART_TYPE.COLUMN_CLUSTERED:
                series.format.fill.solid()
                series.format.fill.fore_color.rgb = rgb(fill)
            else:
                series.format.line.color.rgb = rgb(fill)
        chart.font.size = Pt(12)
        chart.font.name = theme["font_latin"]
        notes = s.get("notes", [])
        self.rect(slide, int(22.2 * CM), int(3.6 * CM), int(10 * CM), int(11.8 * CM), theme["light"])
        self.text(slide, int(23 * CM), int(4.3 * CM), int(8.5 * CM), int(10.5 * CM), notes, 15, theme["dark"],
                  spacing=1.5)

    def bullets(self, s):
        theme = self.theme
        slide = self.new_slide(s["title"])
        items = s["bullets"]
        columns = 2 if len(items) > 4 else 1
        per = (len(items) + columns - 1) // columns
        col_w = int((29.6 / columns) * CM)
        for col in range(columns):
            for row, item in enumerate(items[col * per:(col + 1) * per]):
                x = int(1.8 * CM) + col * col_w
                y = int(4.2 * CM) + row * int(2.6 * CM)
                head, _, body = item.partition("｜") if "｜" in item else item.partition("|")
                self.rect(slide, x, y + int(0.2 * CM), int(0.35 * CM), int(0.35 * CM), theme["accent2"])
                self.text(slide, x + int(0.9 * CM), y, col_w - int(1.6 * CM), int(0.9 * CM), head.strip(), 19,
                          theme["dark"], True)
                if body:
                    self.text(slide, x + int(0.9 * CM), y + int(1 * CM), col_w - int(1.6 * CM), int(1.4 * CM),
                              body.strip(), 14, theme["muted"])

    def table(self, s):
        theme = self.theme
        slide = self.new_slide(s["title"])
        rows = [s["header"]] + s["rows"]
        shape = slide.shapes.add_table(len(rows), len(s["header"]), Emu(int(1.6 * CM)), Emu(int(3.8 * CM)),
                                       W - Emu(int(3.2 * CM)), Emu(int(1.1 * CM * len(rows))))
        table = shape.table
        for r, row in enumerate(rows):
            for c, value in enumerate(row):
                cell = table.cell(r, c)
                cell.text = ""
                run = cell.text_frame.paragraphs[0].add_run()
                run.text = str(value)
                self.font(run, 14, "FFFFFF" if r == 0 else theme["dark"], r == 0)
                cell.fill.solid()
                cell.fill.fore_color.rgb = rgb(theme["accent"] if r == 0 else ("FFFFFF" if r % 2 else theme["light"]))
                cell.vertical_anchor = MSO_ANCHOR.MIDDLE

    def plan(self, s):
        theme = self.theme
        slide = self.new_slide(s["title"])
        steps = s["steps"]
        left, right = int(2.2 * CM), W - int(2.2 * CM)
        y = int(8.2 * CM)
        self.rect(slide, left, y, right - left, int(0.12 * CM), theme["muted"])
        span = (right - left) // len(steps)
        for index, (when, what) in enumerate(steps):
            cx = left + span * index + span // 2
            self.rect(slide, cx - int(0.45 * CM), y - int(0.4 * CM), int(0.9 * CM), int(0.9 * CM), theme["accent"],
                      MSO_SHAPE.OVAL)
            self.text(slide, cx - span // 2, y - int(2.4 * CM), span, int(1.2 * CM), when, 18, theme["accent"], True,
                      "center")
            self.text(slide, cx - span // 2 + int(0.3 * CM), y + int(1.3 * CM), span - int(0.6 * CM), int(4.5 * CM),
                      what, 14, theme["dark"], align="center")

    def closing(self, s):
        theme = self.theme
        slide = self.new_slide()
        self.rect(slide, 0, 0, W, H, theme["accent"])
        self.rect(slide, 0, H - int(0.5 * CM), W, int(0.5 * CM), theme["accent2"])
        self.text(slide, 0, int(6 * CM), W, int(2.4 * CM), s["title"], 44, "FFFFFF", True, "center", "middle")
        self.text(slide, 0, int(9 * CM), W, int(1.2 * CM), s.get("subtitle", ""), 18, "FFFFFF", align="center")


def build(spec):
    deck = Deck(spec)
    for slide in spec["slides"]:
        getattr(deck, slide["kind"])(slide)
    core = deck.prs.core_properties
    core.title = spec["name"]
    core.subject = spec["description"]
    core.author = "SE Office"
    core.category = f"SE Office / {spec['template_id']} v{spec['version']}"
    return deck.prs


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
    if target.suffix.lower() != ".pptx":
        sys.exit("INVALID_TARGET: output path must end with .pptx")
    if target.exists() and "--force" not in sys.argv[2:]:
        sys.exit(f"TARGET_EXISTS: {target} already exists; pass --force to overwrite")
    build_to(spec, target)
    print(json.dumps({"ok": True, "template_id": spec["template_id"], "path": str(target.resolve()),
                      "size_bytes": target.stat().st_size}, ensure_ascii=False))


if __name__ == "__main__":
    main()
