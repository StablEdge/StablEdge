/**
 * StablEdge Chart DSL → ECharts option（纯函数，不 import echarts）。
 *
 * 只输出下面列出的固定键，所有值都是字符串 / 数值 / 数组 / 普通对象：
 * 不出现 formatter 回调、title.link、`image://` 符号、toolbox.dataView、dataset.transform。
 * tooltip 固定 `renderMode: "richText"`，提示框画在 Canvas 上，不经 HTML。
 * 颜色全部来自 `ChartPalette`（渲染器从 CSS 语义 token 读出），这里不写任何色值。
 */
import type { ChartCell, ChartSpec } from "./chartSpec";
import type { ChartPalette } from "./chartRenderer";
import { CHART_LAYOUT, CHART_STACK_GROUP } from "./constants";

export type EchartsOption = Record<string, unknown>;

interface Series {
  name: string;
  /** 与 categories 对齐（类别轴）或 [x, y] 点（散点）。 */
  data: (number | null | [number, number])[];
}

const label = (cell: ChartCell): string => (cell === null ? "" : String(cell));
const num = (cell: ChartCell): number | null => (typeof cell === "number" ? cell : null);

function indexOf(spec: ChartSpec, key: string): number {
  return spec.columns.findIndex((column) => column.key === key);
}

function labelOf(spec: ChartSpec, key: string): string {
  return spec.columns[indexOf(spec, key)]?.label ?? key;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function categories(spec: ChartSpec, key: string): string[] {
  const index = indexOf(spec, key);
  return unique(spec.rows.map((row) => label(row[index])));
}

/** bar / line：宽表每个 y 列一条系列；长表按 series 列分组，按类别对齐，缺的格子为 null。 */
function categorySeries(spec: ChartSpec, xs: string[]): Series[] {
  const xIndex = indexOf(spec, spec.x);
  if (!spec.series) {
    return spec.y.map((key) => {
      const yIndex = indexOf(spec, key);
      const byX = new Map(spec.rows.map((row) => [label(row[xIndex]), num(row[yIndex])]));
      return { name: labelOf(spec, key), data: xs.map((x) => byX.get(x) ?? null) };
    });
  }
  const sIndex = indexOf(spec, spec.series);
  const yIndex = indexOf(spec, spec.y[0]);
  return categories(spec, spec.series).map((name) => {
    const rows = spec.rows.filter((row) => label(row[sIndex]) === name);
    const byX = new Map(rows.map((row) => [label(row[xIndex]), num(row[yIndex])]));
    return { name, data: xs.map((x) => byX.get(x) ?? null) };
  });
}

function scatterSeries(spec: ChartSpec): Series[] {
  const xIndex = indexOf(spec, spec.x);
  const point = (row: ChartCell[], yIndex: number): [number, number] | null => {
    const x = num(row[xIndex]);
    const y = num(row[yIndex]);
    return x === null || y === null ? null : [x, y];
  };
  const collect = (rows: ChartCell[][], yIndex: number) =>
    rows.map((row) => point(row, yIndex)).filter((p): p is [number, number] => p !== null);
  if (!spec.series) {
    return spec.y.map((key) => ({
      name: labelOf(spec, key),
      data: collect(spec.rows, indexOf(spec, key)),
    }));
  }
  const sIndex = indexOf(spec, spec.series);
  const yIndex = indexOf(spec, spec.y[0]);
  return categories(spec, spec.series).map((name) => ({
    name,
    data: collect(
      spec.rows.filter((row) => label(row[sIndex]) === name),
      yIndex,
    ),
  }));
}

function axisStyle(palette: ChartPalette) {
  return {
    axisLabel: { color: palette.muted, fontSize: CHART_LAYOUT.axisFontSize, hideOverlap: true },
    axisLine: { lineStyle: { color: palette.line } },
    axisTick: { lineStyle: { color: palette.line } },
    splitLine: { lineStyle: { color: palette.line } },
  };
}

function baseOption(spec: ChartSpec, palette: ChartPalette, legend: boolean): EchartsOption {
  const top = spec.title ? CHART_LAYOUT.gridTop : CHART_LAYOUT.gridTopNoTitle;
  return {
    animation: false,
    backgroundColor: "transparent",
    color: palette.series,
    textStyle: { color: palette.text },
    aria: { enabled: true },
    ...(spec.title
      ? {
          title: {
            text: spec.title,
            left: "center",
            textStyle: { color: palette.text, fontSize: CHART_LAYOUT.titleFontSize },
          },
        }
      : {}),
    legend: {
      show: legend,
      type: "scroll",
      bottom: 0,
      textStyle: { color: palette.muted },
    },
    grid: {
      left: CHART_LAYOUT.gridSide,
      right: CHART_LAYOUT.gridSide,
      top,
      bottom: CHART_LAYOUT.gridBottom,
      containLabel: true,
    },
  };
}

function tooltip(trigger: "axis" | "item") {
  return { trigger, renderMode: "richText", confine: true };
}

function compileCategory(spec: ChartSpec, palette: ChartPalette): EchartsOption {
  const xs = categories(spec, spec.x);
  const series = categorySeries(spec, xs);
  const isLine = spec.type === "line";
  return {
    ...baseOption(spec, palette, series.length > 1),
    tooltip: tooltip("axis"),
    xAxis: { type: "category", data: xs, boundaryGap: !isLine, ...axisStyle(palette) },
    yAxis: { type: "value", ...(spec.unit ? { name: spec.unit } : {}), ...axisStyle(palette) },
    series: series.map((item) => ({
      type: spec.type,
      name: item.name,
      data: item.data,
      ...(spec.stack ? { stack: CHART_STACK_GROUP } : {}),
      ...(isLine && spec.stack ? { areaStyle: {} } : {}),
    })),
  };
}

function compilePie(spec: ChartSpec, palette: ChartPalette): EchartsOption {
  const xIndex = indexOf(spec, spec.x);
  const yIndex = indexOf(spec, spec.y[0]);
  return {
    ...baseOption(spec, palette, true),
    tooltip: tooltip("item"),
    series: [
      {
        type: "pie",
        name: labelOf(spec, spec.y[0]),
        radius: CHART_LAYOUT.pieRadius,
        label: { color: palette.text },
        data: spec.rows.map((row) => ({ name: label(row[xIndex]), value: num(row[yIndex]) })),
      },
    ],
  };
}

function compileScatter(spec: ChartSpec, palette: ChartPalette): EchartsOption {
  const series = scatterSeries(spec);
  return {
    ...baseOption(spec, palette, series.length > 1),
    tooltip: tooltip("item"),
    xAxis: { type: "value", name: labelOf(spec, spec.x), scale: true, ...axisStyle(palette) },
    yAxis: {
      type: "value",
      ...(spec.unit ? { name: spec.unit } : {}),
      scale: true,
      ...axisStyle(palette),
    },
    series: series.map((item) => ({ type: "scatter", name: item.name, data: item.data })),
  };
}

function compileHeatmap(spec: ChartSpec, palette: ChartPalette): EchartsOption {
  const xs = categories(spec, spec.x);
  const ys = categories(spec, spec.y[0]);
  const [xIndex, yIndex, vIndex] = [spec.x, spec.y[0], spec.value ?? ""].map((key) =>
    indexOf(spec, key),
  );
  const cells = spec.rows
    .map((row) => [
      xs.indexOf(label(row[xIndex])),
      ys.indexOf(label(row[yIndex])),
      num(row[vIndex]),
    ])
    .filter((cell): cell is [number, number, number] => cell[2] !== null);
  const values = cells.map((cell) => cell[2]);
  const base = baseOption(spec, palette, false);
  return {
    ...base,
    tooltip: tooltip("item"),
    grid: { ...(base.grid as object), bottom: CHART_LAYOUT.gridBottom * 2 },
    xAxis: { type: "category", data: xs, ...axisStyle(palette) },
    yAxis: { type: "category", data: ys, ...axisStyle(palette) },
    visualMap: {
      type: "continuous",
      min: values.length ? Math.min(...values) : 0,
      max: values.length ? Math.max(...values) : 0,
      orient: "horizontal",
      left: "center",
      bottom: 0,
      itemHeight: CHART_LAYOUT.visualMapItemHeight,
      textStyle: { color: palette.muted },
      inRange: { color: [palette.heatLow, palette.heatHigh] },
    },
    series: [{ type: "heatmap", name: labelOf(spec, spec.value ?? ""), data: cells }],
  };
}

export function compileToEcharts(spec: ChartSpec, palette: ChartPalette): EchartsOption {
  switch (spec.type) {
    case "pie":
      return compilePie(spec, palette);
    case "scatter":
      return compileScatter(spec, palette);
    case "heatmap":
      return compileHeatmap(spec, palette);
    default:
      return compileCategory(spec, palette);
  }
}
