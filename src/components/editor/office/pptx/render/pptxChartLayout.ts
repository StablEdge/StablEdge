/**
 * 图表布局：把 PptxChartShape 转成与渲染框架无关的「绘制原语」(ChartDrawOp[])。
 *
 * 纯函数、可单测；编辑器（React SVG）与预览（SVG 字符串）共用同一套原语，避免重复几何（DRY）。
 * 坐标系即调用方传入的 frame 像素盒 [0,width]×[0,height]，渲染层把 SVG 等比映射到该盒。
 */
import {
  CHART_CAT_BAND,
  CHART_GRID_TICKS,
  CHART_VALUE_GUTTER,
  EMU_PER_PX,
  CHART_BAR_SERIES_GAP,
  CHART_BAR_SLOT_GAP,
  CHART_LABEL_COLOR,
  CHART_PADDING,
  CHART_PIE_LABEL_RATIO,
  CHART_PIE_RADIUS_RATIO,
  CHART_TITLE_BAND,
} from "../constants";
import type { PptxChartShape } from "../model/pptxChart";
import { legendOps, planLegend, type LegendPlan } from "./pptxChartLegend";
import { colorAt, fmtNum, type ChartDrawOp, type Rect } from "./pptxChartTypes";

export type { ChartDrawOp, ChartTextAnchor } from "./pptxChartTypes";

/** 依标题/图例位置切分出标题区、绘图区与图例区（缺失对应区为 null）。 */
function splitRegions(
  shape: PptxChartShape,
  w: number,
  h: number,
  legendPlan: LegendPlan | null,
): { plot: Rect; legend: Rect | null; title: Rect | null } {
  const titleH = shape.title ? CHART_TITLE_BAND : 0;
  const title = shape.title
    ? { x: CHART_PADDING, y: CHART_PADDING, w: w - 2 * CHART_PADDING, h: CHART_TITLE_BAND }
    : null;
  const top = CHART_PADDING + titleH;
  const inner: Rect = {
    x: CHART_PADDING,
    y: top,
    w: w - 2 * CHART_PADDING,
    h: h - top - CHART_PADDING,
  };
  if (!legendPlan) return { plot: inner, legend: null, title };
  const band = legendPlan.bandPx;
  const col = legendPlan.colPx;
  switch (shape.legendPos) {
    case "b":
      return {
        plot: { ...inner, h: inner.h - band },
        legend: { x: inner.x, y: inner.y + inner.h - band, w: inner.w, h: band },
        title,
      };
    case "t":
      return {
        plot: { ...inner, y: inner.y + band, h: inner.h - band },
        legend: { x: inner.x, y: inner.y, w: inner.w, h: band },
        title,
      };
    case "l":
      return {
        plot: { ...inner, x: inner.x + col, w: inner.w - col },
        legend: { x: inner.x, y: inner.y, w: col, h: inner.h },
        title,
      };
    default:
      return {
        plot: { ...inner, w: inner.w - col },
        legend: { x: inner.x + inner.w - col, y: inner.y, w: col, h: inner.h },
        title,
      };
  }
}

function arcPath(cx: number, cy: number, r: number, startDeg: number, sweepDeg: number): string {
  const a0 = (startDeg * Math.PI) / 180;
  const a1 = ((startDeg + sweepDeg) * Math.PI) / 180;
  const x0 = cx + r * Math.cos(a0);
  const y0 = cy + r * Math.sin(a0);
  const x1 = cx + r * Math.cos(a1);
  const y1 = cy + r * Math.sin(a1);
  const large = sweepDeg > 180 ? 1 : 0;
  return `M${cx} ${cy} L${x0} ${y0} A${r} ${r} 0 ${large} 1 ${x1} ${y1} Z`;
}

function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

/** 环形扇区路径（外弧正向 + 内弧反向）。 */
function annulusPath(
  cx: number,
  cy: number,
  rOuter: number,
  rInner: number,
  startDeg: number,
  sweepDeg: number,
): string {
  const [ox0, oy0] = polar(cx, cy, rOuter, startDeg);
  const [ox1, oy1] = polar(cx, cy, rOuter, startDeg + sweepDeg);
  const [ix1, iy1] = polar(cx, cy, rInner, startDeg + sweepDeg);
  const [ix0, iy0] = polar(cx, cy, rInner, startDeg);
  const large = sweepDeg > 180 ? 1 : 0;
  return (
    `M${ox0} ${oy0} A${rOuter} ${rOuter} 0 ${large} 1 ${ox1} ${oy1} ` +
    `L${ix1} ${iy1} A${rInner} ${rInner} 0 ${large} 0 ${ix0} ${iy0} Z`
  );
}

function pointLabel(shape: PptxChartShape, value: number, percent: number): string | null {
  const parts: string[] = [];
  if (shape.showValue) parts.push(fmtNum(value));
  if (shape.showPercent) parts.push(`${(percent * 100).toFixed(1)}%`);
  return parts.length > 0 ? parts.join(", ") : null;
}

function pieOps(shape: PptxChartShape, plot: Rect): ChartDrawOp[] {
  const ops: ChartDrawOp[] = [];
  const points = shape.series[0]?.points ?? [];
  const total = points.reduce((sum, p) => sum + Math.max(0, p.value), 0);
  const cx = plot.x + plot.w / 2;
  const cy = plot.y + plot.h / 2;
  const r = (Math.min(plot.w, plot.h) / 2) * CHART_PIE_RADIUS_RATIO;
  if (total <= 0 || r <= 0) return ops;

  const holeR = Math.max(0, Math.min(0.85, shape.holePct / 100)) * r;
  const labelR = holeR > 0 ? (r + holeR) / 2 : r * CHART_PIE_LABEL_RATIO;
  const positive = points.filter((p) => p.value > 0);
  let startDeg = -90;
  points.forEach((p, i) => {
    if (p.value <= 0) return;
    const sweep = (p.value / total) * 360;
    const fill = colorAt(shape, 0, i);
    if (positive.length === 1) {
      // 单一 100% 扇区：整圆 / 整环（整环拆成两段半弧避免起止点重合）。
      if (holeR > 0) {
        ops.push({ kind: "path", d: annulusPath(cx, cy, r, holeR, -90, 180), fill });
        ops.push({ kind: "path", d: annulusPath(cx, cy, r, holeR, 90, 180), fill });
      } else {
        ops.push({ kind: "circle", cx, cy, r, fill });
      }
    } else {
      const d =
        holeR > 0
          ? annulusPath(cx, cy, r, holeR, startDeg, sweep)
          : arcPath(cx, cy, r, startDeg, sweep);
      ops.push({ kind: "path", d, fill });
    }
    const label = pointLabel(shape, p.value, p.value / total);
    if (label) {
      const [lx, ly] = polar(cx, cy, labelR, startDeg + sweep / 2);
      ops.push({
        kind: "text",
        x: lx,
        y: ly + shape.dataFontPx / 3,
        text: label,
        size: shape.dataFontPx,
        fill: shape.dataColor,
        anchor: "middle",
      });
    }
    startDeg += sweep;
  });
  return ops;
}

/** 给定最大值算「漂亮」刻度（1/2/5×10^n 步进），返回刻度列表与上限。 */
function niceTicks(max: number, count: number): { ticks: number[]; niceMax: number } {
  if (max <= 0) return { ticks: [0, 1], niceMax: 1 };
  const rawStep = max / count;
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  const niceMax = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= niceMax + step * 1e-6; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { ticks, niceMax };
}

function barOps(shape: PptxChartShape, plot: Rect): ChartDrawOp[] {
  const ops: ChartDrawOp[] = [];
  const cats = shape.categories;
  const nSeries = shape.series.length;
  if (cats.length === 0 || nSeries === 0) return ops;
  let max = 0;
  for (const s of shape.series) for (const p of s.points) max = Math.max(max, p.value);
  const horizontal = shape.barDir === "bar";
  const f = shape.dataFontPx;
  const { ticks, niceMax } = niceTicks(max, CHART_GRID_TICKS);

  // 预留值轴刻度文字与类别文字空间，得到真正画柱的内框。
  const inner: Rect = horizontal
    ? {
        x: plot.x + CHART_VALUE_GUTTER,
        y: plot.y,
        w: plot.w - CHART_VALUE_GUTTER,
        h: plot.h - CHART_CAT_BAND,
      }
    : {
        x: plot.x + CHART_VALUE_GUTTER,
        y: plot.y,
        w: plot.w - CHART_VALUE_GUTTER,
        h: plot.h - CHART_CAT_BAND,
      };
  const valAxis = horizontal ? inner.w : inner.h;

  // 值轴网格线 + 刻度数字。
  for (const tick of ticks) {
    const frac = tick / niceMax;
    if (horizontal) {
      const x = inner.x + frac * inner.w;
      if (shape.gridColor !== null)
        ops.push({
          kind: "line",
          x1: x,
          y1: inner.y,
          x2: x,
          y2: inner.y + inner.h,
          stroke: shape.gridColor,
        });
      ops.push({
        kind: "text",
        x,
        y: inner.y + inner.h + f,
        text: fmtNum(tick),
        size: f,
        fill: CHART_LABEL_COLOR,
        anchor: "middle",
      });
    } else {
      const y = inner.y + inner.h - frac * inner.h;
      if (shape.gridColor !== null)
        ops.push({
          kind: "line",
          x1: inner.x,
          y1: y,
          x2: inner.x + inner.w,
          y2: y,
          stroke: shape.gridColor,
        });
      ops.push({
        kind: "text",
        x: inner.x - 4,
        y: y + f / 3,
        text: fmtNum(tick),
        size: f,
        fill: CHART_LABEL_COLOR,
        anchor: "end",
      });
    }
  }

  // 沿「类别轴」长度切槽，槽内按系列均分。
  const catAxis = horizontal ? inner.h : inner.w;
  const slot = catAxis / cats.length;
  const slotPad = (slot * CHART_BAR_SLOT_GAP) / 2;
  const barSpan = (slot - 2 * slotPad) / nSeries;
  const barW = barSpan * (1 - CHART_BAR_SERIES_GAP);

  cats.forEach((cat, ci) => {
    const slotStart = (horizontal ? inner.y : inner.x) + ci * slot + slotPad;
    shape.series.forEach((series, si) => {
      const value = Math.max(0, series.points[ci]?.value ?? 0);
      const length = (value / niceMax) * valAxis;
      const fill = colorAt(shape, si, ci);
      const cross = slotStart + si * barSpan + (barSpan - barW) / 2;
      if (horizontal) {
        ops.push({ kind: "rect", x: inner.x, y: cross, w: length, h: barW, fill });
        if (shape.showValue && value > 0)
          ops.push({
            kind: "text",
            x: inner.x + length + 4,
            y: cross + barW / 2 + f / 3,
            text: fmtNum(value),
            size: f,
            fill: CHART_LABEL_COLOR,
            anchor: "start",
          });
      } else {
        ops.push({
          kind: "rect",
          x: cross,
          y: inner.y + inner.h - length,
          w: barW,
          h: length,
          fill,
        });
        if (shape.showValue && value > 0)
          ops.push({
            kind: "text",
            x: cross + barW / 2,
            y: inner.y + inner.h - length - 4,
            text: fmtNum(value),
            size: f,
            fill: CHART_LABEL_COLOR,
            anchor: "middle",
          });
      }
    });
    const center = slotStart - slotPad + slot / 2;
    if (horizontal)
      ops.push({
        kind: "text",
        x: inner.x - 4,
        y: center + f / 3,
        text: cat,
        size: f,
        fill: CHART_LABEL_COLOR,
        anchor: "end",
      });
    else
      ops.push({
        kind: "text",
        x: center,
        y: inner.y + inner.h + f,
        text: cat,
        size: f,
        fill: CHART_LABEL_COLOR,
        anchor: "middle",
      });
  });
  return ops;
}

export interface ChartLayout {
  viewW: number;
  viewH: number;
  ops: ChartDrawOp[];
}

/**
 * 由 frame 像素盒(box*scale) + 当前缩放推导「设计像素」viewBox 尺寸（与缩放无关）。
 * 渲染层据此设 SVG viewBox，使扇区/柱与标签/图例随缩放一致缩放且字号量级合理。
 */
export function chartNaturalSize(
  boxWidthPx: number,
  boxHeightPx: number,
  scale: number,
): { natW: number; natH: number } {
  return {
    natW: boxWidthPx / scale / EMU_PER_PX,
    natH: boxHeightPx / scale / EMU_PER_PX,
  };
}

/** 生成图表绘制原语；width/height 为 frame 像素盒尺寸。 */
export function buildChartLayout(
  shape: PptxChartShape,
  width: number,
  height: number,
): ChartLayout {
  const legendPlan = planLegend(shape, width - 2 * CHART_PADDING);
  const { plot, legend, title } = splitRegions(shape, width, height, legendPlan);
  const ops = shape.kind === "pie" ? pieOps(shape, plot) : barOps(shape, plot);
  if (legend && legendPlan) ops.push(...legendOps(shape, legend, legendPlan));
  if (title && shape.title) {
    ops.push({
      kind: "text",
      x: title.x + title.w / 2,
      y: title.y + shape.titleFontPx,
      text: shape.title,
      size: shape.titleFontPx,
      fill: shape.titleColor,
      anchor: "middle",
    });
  }
  return { viewW: width, viewH: height, ops };
}
