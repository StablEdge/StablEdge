"""对话内图表（StablEdge Chart DSL）的提示词片段：何时用图、何时用表，DSL 说明与示例。

上限数值必须与前端 `src/features/chat/chart/constants.ts` 一致，`test_chart_rules.py` 逐项核对。
前端负责校验与降级（手机、远端投送收到的是表格文本），这里只教模型写对格式；不教任何图表库原生字段。
"""

from __future__ import annotations

CHART_FENCE_LANGUAGE = "stabledge-chart"
CHART_SPEC_VERSION = 1
CHART_MAX_ROWS = 500
CHART_MAX_COLUMNS = 16
CHART_MAX_SERIES = 12
CHART_MAX_POINTS = 2000

CHART_RULES = f"""\

## Data charts (```{CHART_FENCE_LANGUAGE})

### Chart or table
- Use a chart to show a trend (line), compare sizes or shares (bar / stacked / pie), show correlation (scatter), \
or show a distribution over two dimensions (heatmap).
- Use a table when exact values matter, there are more than 4 columns, there are only one or two rows, or the data \
exceeds the limits. When unsure, use a table.
- Under the chart, state the conclusion in one or two sentences; never post a chart alone.

### Format
Use the code block language `{CHART_FENCE_LANGUAGE}`. The content is one JSON object with only these keys:
`v` (always {CHART_SPEC_VERSION}), `type` (bar / line / pie / scatter / heatmap), `title`, `unit`,
`columns` (column key strings or `{{"key","label","type":"number|string|time","unit"}}`),
`rows` (a 2D array aligned with columns, or an array of objects keyed by column key), `x`, `y` (one or more numeric \
columns), `series` (grouping column, for long tables), `value` (heatmap only), `stack` (true stacks bar / line).
- Pie: `x` is the category column plus one `y`. Scatter: `x` and `y` are both numeric columns.
- Heatmap: one cell per row; `x` category column × `y` category column, `value` numeric column.
- Write `title`, `unit` and column labels in the user's language.
- Cells may only be numbers, short text or null; no functions, HTML, links or native chart-library config.
- Limits: {CHART_MAX_ROWS} rows, {CHART_MAX_COLUMNS} columns, {CHART_MAX_SERIES} series, {CHART_MAX_POINTS} data \
points; beyond that, use a table or export a file.

### Examples
```{CHART_FENCE_LANGUAGE}
{{"v":1,"type":"bar","title":"Quarterly revenue","unit":"k USD","columns":["Quarter","East","South"],"rows":[["Q1",120,95],["Q2",138,101]],"x":"Quarter","y":["East","South"]}}
```
```{CHART_FENCE_LANGUAGE}
{{"v":1,"type":"heatmap","columns":["Day","Slot","Visits"],"rows":[["Mon","AM",32],["Mon","PM",18]],"x":"Day","y":"Slot","value":"Visits"}}
```\
"""


def get_chart_rules() -> str:
    return CHART_RULES
