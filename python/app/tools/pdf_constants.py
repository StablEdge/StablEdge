"""PDF 读取（`pdf_read` 工具与知识库抽取）共用的常量。

阈值的数值沿用换库（0.4.5 移除 AGPL PDF 库）前 `pdf_tool.py` 里的写死值，一个都没改：
`pdf_read` 的 profile（`chars_per_page` / `is_scanned` / `is_garbled`）是模型据以
决定"读文字还是走视觉"的依据，阈值一动，同一份 PDF 的判定就会变。
"""

from __future__ import annotations

#: 平均每页（清洗前）少于这么多字符就判为扫描件 / 近乎无文字。
SCANNED_CHARS_PER_PAGE = 50

#: 去空白后短于此长度的文本不做乱码判定——样本太小，比例没有意义。
GARBLED_MIN_CHARS = 20
#: "可读字符"占比低于此值判为乱码（字体编码损坏 / 加密）。
GARBLED_READABLE_RATIO = 0.4
#: 非空行少于此数不做"水印行占比"判定。
GARBLED_MIN_LINES = 3
#: 水印 hash 行占非空行的比例超过此值判为乱码（招聘平台防爬水印）。
GARBLED_HASH_LINE_RATIO = 0.6
#: 短于此长度的行不可能是水印 hash 行。
WATERMARK_MIN_LINE_CHARS = 20

#: query 模式：每处命中前后各带几行上下文；最多返回几处命中。
SEARCH_CONTEXT_LINES = 3
SEARCH_MAX_MATCHES = 20

#: 视觉回退指令里建议的渲染分辨率；PDF 用户空间单位是 1/72 英寸。
RENDER_DPI = 150
PDF_POINTS_PER_INCH = 72

#: 每页正文前的分页标记，模型据此引用页码（格式与旧实现逐字一致）。
PAGE_HEADER_TEMPLATE = "=== Page {page}/{total} ==="

#: pdfium 原始文本 → 与旧实现一致的形态（按顺序替换）。下游（水印过滤、query 逐行匹配、
#: 知识库分块）都假设 LF 换行、词间是空格：
#: - CRLF / CR → LF；
#: - pdfium 把断行连字符（`prior-` + 换行 + `year`）标成 U+0002，旧实现输出 `-`；
#: - 部分 PDF 的词间距被 pdfium 输出成制表符，旧实现是空格——不换的话 `query="prior year"` 搜不到。
PDFIUM_TEXT_REPLACEMENTS = (("\r\n", "\n"), ("\r", "\n"), ("\x02", "-"), ("\t", " "))

# --- 版面增强：表格 → Markdown、上下标 → `^` / `_`（`pdf_layout` / `pdf_scripts` / `pdf_tables`）---
# 这一组只影响 `pdf_read` 输出的正文形态，不参与 profile 判定（profile 仍按上面的阈值、
# 用旧的整页文本计算）。长度单位是 PDF point；带 `_EM` / `_RATIO` 后缀的是"本行正文字号的倍数"，
# 这样同一套阈值对 9pt 论文和 12pt 公文都成立。

#: 单页字符数超过它就不做逐字符分析，直接用旧的整页文本：逐字符走 ctypes 的开销与字符数成正比。
LAYOUT_PAGE_MAX_CHARS = 20_000
#: 单次 `pdf_read` 调用的版面增强时长预算（秒，从调用开始计）；超时后剩余页面走旧路径，几百页的 PDF 不被拖慢。
LAYOUT_DOC_TIME_BUDGET_S = 8.0

#: 字号 ≤ 本行正文字号 × 此比例才可能是上下标（LaTeX 上下标约为正文的 0.7 倍）。
SCRIPT_MAX_SIZE_RATIO = 0.85
#: 基线偏移 ≥ 正文字号 × 此比例才算上下标；小于它的是同基线的小字（small caps、小号单位）。
SCRIPT_MIN_SHIFT_RATIO = 0.1
#: 基线偏移 > 正文字号 × 此比例时已是另一行文字，不再当作上下标。
SCRIPT_MAX_SHIFT_RATIO = 0.8
#: 上下标与前一个字符的水平间隙上限（正文字号倍数）；离得远的小字不是它的上下标。
SCRIPT_MAX_GAP_RATIO = 0.5
#: 与正文字号相差在此比例内的字符算"正文字号"（同一字体不同字形的字号会有舍入误差）。
SCRIPT_BODY_SIZE_TOL = 0.05
#: 正文字号取"占本行字符数至少此比例的最大字号"，而不是出现最多的字号：
#: 表头 `d_model d_ff d_k` 这种行里下标字符比正文还多，按众数会把正文当成上标。
SCRIPT_BODY_MIN_SHARE = 0.25
#: pdfium 有时把上下标单独切成一行（`O(n` / `2` / `· d)`）；这种"孤行"最多这么多个字符才按上下标接回去。
SCRIPT_ORPHAN_MAX_CHARS = 12
#: 孤行只接在字母数字或这些右括号后面：分式的分子（`√` 后面的 `1`）也是"紧贴的小字"，但不是上标。
SCRIPT_ORPHAN_BASE_EXTRA = frozenset(")]}")
#: 接回孤行时，若前后两段之间的水平间隙 > 正文字号 × 此值，换行改成一个空格，否则直接相连
#: （实测上标与右括号间隙约 0.15 字号，与二元运算符 `·` 约 0.4 字号）。
SCRIPT_JOIN_SPACE_EM = 0.25
#: 整段都是这些符号的上标保持原样：脚注 / 作者标记（∗ † ‡）、角分与度数，加 `^` 只添噪音。
SCRIPT_PLAIN_MARKS = frozenset("*∗†‡§¶‖′″'°")
#: 上下标的 ASCII 写法；上下标后面紧跟字母数字时用花括号包起来（`x^{2}y`），避免歧义。
SUPERSCRIPT_MARK = "^"
SUBSCRIPT_MARK = "_"
SCRIPT_GROUP_OPEN = "{"
SCRIPT_GROUP_CLOSE = "}"

#: 高度 ≤ 此值的路径对象算横线（booktabs 的 \toprule 约 0.8pt，加线宽余量）。
RULE_MAX_THICKNESS_PT = 3.0
#: 比它短的横线不参与表格判定（下划线、公式分数线之外的碎线）。
RULE_MIN_LENGTH_PT = 10.0
#: 段数不超过它的非细线路径当作矩形，取其上下边当横线（带框线表格的单元格）。
RECT_MAX_SEGMENTS = 5
#: y 相差在此范围内的横线视为同一条（相邻单元格的公共边、双线）。
RULE_SAME_Y_TOL_PT = 1.5
#: 同一 y 上首尾间隙不超过它的横线段拼成一条。
RULE_JOIN_GAP_PT = 2.0
#: 两条横线左右端点都相差在此范围内才算同一张表的"整宽横线"。
RULE_EXTENT_TOL_PT = 3.0
#: 整宽横线至少这么长才可能是表格边界。
TABLE_MIN_WIDTH_PT = 60.0
#: 第一、二条整宽横线之间超过这么多行文字就不当表头，整张表回退纯文本（防把正文误判成表头）。
TABLE_HEADER_MAX_ROWS = 3
#: 表格至少要有的列数 / 数据行数，达不到就不按表格输出。
TABLE_MIN_COLUMNS = 2
TABLE_MIN_DATA_ROWS = 1
#: 同一行里字符间隙 > 字号 × 此值就切成两个单元格（词间空格约 0.3 字号，LaTeX 列间距约 1.2 字号）。
CELL_GAP_EM = 0.8
#: 基线相差 ≤ 字号 × 此值的字符归入同一表格行。
ROW_BASELINE_TOL_EM = 0.3
#: 表头文字下方这么远（字号倍数）以内的局部横线（\cmidrule）决定它跨哪几列。
CMIDRULE_MAX_DROP_EM = 1.0
#: 局部横线：长度不到整宽横线的这个比例。
CMIDRULE_MAX_WIDTH_RATIO = 0.9
#: 切开"被并成一段的相邻单元格"时，每段须盖住所属列对齐位置的容差（point）。
TABLE_ALIGN_TOL_PT = 1.0
#: 切点两侧字符的间隙至少要有字号 × 此值（词间距约 0.3 字号，词内字距接近 0），不在单词中间下刀。
TABLE_SPLIT_MIN_GAP_EM = 0.15
#: 最满的数据行至少要填满这个比例的列，否则多半是把公式括号、多行单元格切成了碎列，不按表格输出。
TABLE_MIN_FULLEST_ROW_RATIO = 0.75
#: 带小数的数值单元格（`30.0`、`-1.5%`）；表头行里一半以上是这种单元格，说明"表头"其实是数据行。
#: 不含纯整数，年份表头（2019 / 2020）不受影响。
TABLE_DECIMAL_CELL_PATTERN = r"[−\-+±]?\d+(?:[.,]\d+)+%?"
#: Markdown 表格的分隔行单元格。
TABLE_SEPARATOR_CELL = "---"

#: 依赖缺失时的可读提示：sidecar 打包清单里漏了它，就会落到这里。
PDF_BACKEND_MISSING = (
    "pypdfium2 is not installed. "
    "Run `pip install pypdfium2` in the sidecar environment, "
    "or add it to requirements-build.txt for production builds."
)
