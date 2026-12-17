/**
 * 图表渲染共享原语与小工具：被布局（pptxChartLayout）与图例（pptxChartLegend）共用，
 * 单独成文以避免两者互相 import 形成环（DRY + 无循环依赖）。
 */
import type { PptxChartShape } from "../model/pptxChart";

export type ChartTextAnchor = "start" | "middle" | "end";

export type ChartDrawOp =
  | { kind: "path"; d: string; fill: string }
  | { kind: "circle"; cx: number; cy: number; r: number; fill: string }
  | { kind: "rect"; x: number; y: number; w: number; h: number; fill: string }
  | { kind: "line"; x1: number; y1: number; x2: number; y2: number; stroke: string }
  | {
      kind: "text";
      x: number;
      y: number;
      text: string;
      size: number;
      fill: string;
      anchor: ChartTextAnchor;
    };

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 取某数据点的填充色：数据点色 → 系列色 → 调色板轮转 → 兜底灰。 */
export function colorAt(shape: PptxChartShape, seriesIdx: number, pointIdx: number): string {
  const series = shape.series[seriesIdx];
  const point = series?.points[pointIdx];
  return (
    point?.colorHex ??
    series?.colorHex ??
    shape.palette[(shape.kind === "pie" ? pointIdx : seriesIdx) % shape.palette.length] ??
    "#888888"
  );
}

/** 数值格式化：整数原样，否则保留两位小数。 */
export function fmtNum(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
}
