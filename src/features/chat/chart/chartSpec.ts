/**
 * StablEdge Chart DSL：模型在 ```stabledge-chart 代码块里写的声明式 JSON。
 *
 * 模型只写这一层，不写任何图表库的原生 option；前端校验（`validateChartSpec`）后再编译成
 * ECharts option（`compileToEcharts`）。同一份 columns / rows 同时是图、表、CSV 的数据源。
 *
 * 各图的字段：
 * - bar / line：`x` 类别列；`y` 一到多个数值列（宽表），或 `y` 一列 + `series` 分组列（长表）；
 *   `stack: true` 为堆叠柱 / 堆叠面积。
 * - pie：`x` 类别列，`y` 一个数值列。
 * - scatter：`x` 数值列，`y` 一到多个数值列，可选 `series` 分组列。
 * - heatmap：`x` 类别列 × `y` 类别列，`value` 数值列；每行一个格子（长表）。
 */
import type {
  CHART_COLUMN_TYPES,
  CHART_SPEC_VERSION,
  CHART_TYPES,
  ChartErrorCode,
} from "./constants";

export type ChartType = (typeof CHART_TYPES)[number];
export type ChartColumnType = (typeof CHART_COLUMN_TYPES)[number];
/** 单元格只收纯数据：有限数值、短字符串、空。 */
export type ChartCell = string | number | null;

export interface ChartColumn {
  key: string;
  /** 表头 / 图例显示名；缺省用 key。 */
  label: string;
  type: ChartColumnType;
  unit?: string;
}

/** 校验通过、规范化之后的 spec：rows 一律是与 columns 对齐的二维数组。 */
export interface ChartSpec {
  v: typeof CHART_SPEC_VERSION;
  type: ChartType;
  title?: string;
  unit?: string;
  columns: ChartColumn[];
  rows: ChartCell[][];
  x: string;
  /** 数值列（heatmap 时是 y 轴类别列，只有一个）。 */
  y: string[];
  series?: string;
  /** 仅 heatmap：格子取值的数值列。 */
  value?: string;
  stack: boolean;
}

export type ChartValidation =
  | { ok: true; spec: ChartSpec }
  | { ok: false; code: ChartErrorCode; reason: string };

/** 表格视图 / CSV / Markdown 降级共用的二维表。 */
export interface ChartTable {
  header: string[];
  rows: ChartCell[][];
}
