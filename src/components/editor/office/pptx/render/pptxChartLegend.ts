/**
 * 图例排布与绘制：横向自动换行成均衡网格，纵向单列。纯函数，与渲染框架无关。
 * 从 pptxChartLayout 拆出以控制单文件行数并隔离图例逻辑（DRY）。
 */
import { CHART_LEGEND_SWATCH } from "../constants";
import type { PptxChartShape } from "../model/pptxChart";
import { colorAt, type ChartDrawOp, type Rect } from "./pptxChartTypes";

export interface LegendPlan {
  entries: { label: string; color: string }[];
  cols: number;
  rows: number;
  /** 横向图例占用的条高；纵向为 0。 */
  bandPx: number;
  /** 纵向图例占用的列宽；横向为 0。 */
  colPx: number;
}

/** 粗估文本宽度（CJK≈1em，ASCII≈0.55em），用于图例换行排布。 */
function estTextWidth(text: string, fontPx: number): number {
  let w = 0;
  for (const ch of text) w += ch.charCodeAt(0) < 128 ? fontPx * 0.55 : fontPx;
  return w;
}

/** 图例条目：饼图取各扇区类别，其它取各系列名。 */
export function legendEntries(shape: PptxChartShape): { label: string; color: string }[] {
  if (shape.kind === "pie") {
    return (shape.series[0]?.points ?? []).map((p, i) => ({
      label: p.cat,
      color: colorAt(shape, 0, i),
    }));
  }
  return shape.series.map((s, i) => ({
    label: s.name ?? `系列${i + 1}`,
    color: colorAt(shape, i, 0),
  }));
}

/** 依字号与可用宽度规划图例（横向自动换行成网格）。无图例返回 null。 */
export function planLegend(shape: PptxChartShape, availW: number): LegendPlan | null {
  if (!shape.legendPos) return null;
  const entries = legendEntries(shape);
  if (entries.length === 0) return null;
  const f = shape.legendFontPx;
  const maxText = Math.max(...entries.map((e) => estTextWidth(e.label, f)));
  const itemW = CHART_LEGEND_SWATCH + 6 + maxText + 14;
  const lineH = f + 10;
  if (shape.legendPos === "b" || shape.legendPos === "t") {
    const fit = Math.max(1, Math.min(entries.length, Math.floor(availW / itemW)));
    const rows = Math.ceil(entries.length / fit);
    // 行数确定后回算列数，使各行尽量均衡（如 4 项在可容 3 列时排成 2×2 而非 3+1）。
    const cols = Math.ceil(entries.length / rows);
    return { entries, cols, rows, bandPx: rows * lineH + 6, colPx: 0 };
  }
  return { entries, cols: 1, rows: entries.length, bandPx: 0, colPx: itemW + 8 };
}

/** 按规划好的网格绘制图例（横向居中成多行多列；纵向单列）。 */
export function legendOps(shape: PptxChartShape, region: Rect, plan: LegendPlan): ChartDrawOp[] {
  const ops: ChartDrawOp[] = [];
  const { entries, cols, rows } = plan;
  const f = shape.legendFontPx;
  const swatch = CHART_LEGEND_SWATCH;
  const lineH = f + 10;
  const horizontal = shape.legendPos === "b" || shape.legendPos === "t";
  if (horizontal) {
    const cellW = region.w / cols;
    const gridH = rows * lineH;
    const top = region.y + (region.h - gridH) / 2;
    entries.forEach((e, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const itemW = swatch + 6 + estTextWidth(e.label, f);
      const x = region.x + col * cellW + Math.max(0, (cellW - itemW) / 2);
      const y = top + row * lineH + lineH / 2;
      ops.push({ kind: "rect", x, y: y - swatch / 2, w: swatch, h: swatch, fill: e.color });
      ops.push({
        kind: "text",
        x: x + swatch + 6,
        y: y + f / 3,
        text: e.label,
        size: f,
        fill: shape.legendColor,
        anchor: "start",
      });
    });
    return ops;
  }
  entries.forEach((e, i) => {
    const y = region.y + i * lineH + lineH / 2;
    ops.push({ kind: "rect", x: region.x, y: y - swatch / 2, w: swatch, h: swatch, fill: e.color });
    ops.push({
      kind: "text",
      x: region.x + swatch + 6,
      y: y + f / 3,
      text: e.label,
      size: f,
      fill: shape.legendColor,
      anchor: "start",
    });
  });
  return ops;
}
