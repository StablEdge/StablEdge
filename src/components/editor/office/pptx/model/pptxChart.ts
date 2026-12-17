/**
 * 图表解析：p:graphicFrame[graphicData=chart] → chartN.xml 的饼图/柱状图模型（纯解析）。
 *
 * 用 chart part 内嵌的 strCache/numCache（无需读外部 xlsx）离线还原类别与数值；
 * 颜色复用 colorStyleFromContainer，几何/组变换/rels 复用既有入口（DRY）。
 * v1 仅 pie + bar（含 col/bar 方向、多系列簇状）；其余类型不产出（留 LibreOffice 兜底）。
 */
import type JSZip from "jszip";
import {
  CHART_FALLBACK_PALETTE,
  CHART_GRAPHIC_DATA_URI,
  CHART_GRID_COLOR,
  CHART_LABEL_COLOR,
  CHART_PT_TO_PX,
  CHART_TITLE_COLOR,
  CHART_TITLE_FONT,
  DEFAULT_CHART_FONT_PT,
  DEFAULT_DOUGHNUT_HOLE_PCT,
} from "../constants";
import { colorStyleFromContainer, directChildByTag, firstByTag, intAttr } from "./pptxOoxmlStyle";
import { applyGroupTransform, resolveGroupTransform } from "./pptxGroupTransform";
import { partRelationships } from "./pptxRels";
import type { PptxTheme } from "./pptxTheme";
import { parseXml, treeOrderOf, type PptxTreeOrdered } from "./pptxXmlTree";

export type PptxChartKind = "pie" | "bar";
export type PptxBarDir = "col" | "bar";
export type PptxLegendPos = "b" | "t" | "l" | "r";

export interface PptxChartPoint {
  cat: string;
  value: number;
  /** 数据点显式颜色（饼图 dPt）；无则由渲染层取调色板。 */
  colorHex: string | null;
}

export interface PptxChartSeries {
  name: string | null;
  /** 系列显式颜色（柱状）；无则由渲染层取调色板。 */
  colorHex: string | null;
  points: PptxChartPoint[];
}

export interface PptxChartShape extends PptxTreeOrdered {
  shapeId: string;
  name: string;
  xEmu: number | null;
  yEmu: number | null;
  cxEmu: number | null;
  cyEmu: number | null;
  kind: PptxChartKind;
  /** 仅 kind=bar：col=竖向柱，bar=横向条。 */
  barDir: PptxBarDir | null;
  /** 环形图中心挖空比例（0–100，0=实心饼）。 */
  holePct: number;
  categories: string[];
  series: PptxChartSeries[];
  /** 调色板（主题 accent 优先，缺失退标准 accent 值）；渲染层按序兜底。 */
  palette: string[];
  /** 图表标题（仅显式 c:title；无则 null，避免与目标渲染器多出自动标题）。 */
  title: string | null;
  legendPos: PptxLegendPos | null;
  showValue: boolean;
  showPercent: boolean;
  /** 数据标签字号（px@96dpi，由 dLbls/txPr 的 sz 推导）。 */
  dataFontPx: number;
  /** 图例字号（px@96dpi，由 legend/txPr 或图表级 txPr 推导）。 */
  legendFontPx: number;
  /** 数据标签颜色（dLbls/txPr 优先，其次图表级 txPr，最终兜底常量）。 */
  dataColor: string;
  /** 图例文字颜色（legend/txPr 优先，其次图表级 txPr，最终兜底常量）。 */
  legendColor: string;
  /** 标题文字颜色（title/txPr 优先，最终兜底常量）。 */
  titleColor: string;
  /** 标题字号（title/txPr 推导；无则常量兜底）。 */
  titleFontPx: number;
  /** 主网格线颜色：null 表示不显示网格线。 */
  gridColor: string | null;
}

function paletteOf(theme: PptxTheme): string[] {
  const accents = ["accent1", "accent2", "accent3", "accent4", "accent5", "accent6"]
    .map((k) => theme.colors[k])
    .filter((c): c is string => Boolean(c));
  return accents.length > 0 ? accents : [...CHART_FALLBACK_PALETTE];
}

/** c:pt[idx]/c:v → Map(idx → 文本)；strCache/numCache 通用。 */
function cachePoints(ref: Element | null): Map<number, string> {
  const map = new Map<number, string>();
  if (!ref) return map;
  const pts = ref.getElementsByTagName("c:pt");
  for (let i = 0; i < pts.length; i += 1) {
    const pt = pts.item(i);
    const idx = intAttr(pt, "idx");
    if (idx === null) continue;
    map.set(idx, firstByTag(pt!, "c:v")?.textContent ?? "");
  }
  return map;
}

function pointCount(ref: Element | null, fallback: Map<number, string>): number {
  const count = intAttr(ref ? firstByTag(ref, "c:ptCount") : null, "val");
  if (count !== null) return count;
  let max = -1;
  for (const idx of fallback.keys()) max = Math.max(max, idx);
  return max + 1;
}

function solidHex(container: Element | null, theme: PptxTheme): string | null {
  return colorStyleFromContainer(directChildByTag(container, "a:solidFill"), theme)?.hex ?? null;
}

/** 数据点颜色（c:dPt/c:idx + c:spPr/a:solidFill）→ Map(idx → hex)。 */
function dataPointColors(ser: Element, theme: PptxTheme): Map<number, string> {
  const map = new Map<number, string>();
  const dpts = ser.getElementsByTagName("c:dPt");
  for (let i = 0; i < dpts.length; i += 1) {
    const dpt = dpts.item(i);
    if (!dpt) continue;
    const idx = intAttr(firstByTag(dpt, "c:idx"), "val");
    const hex = solidHex(directChildByTag(dpt, "c:spPr"), theme);
    if (idx !== null && hex) map.set(idx, hex);
  }
  return map;
}

function parseSeries(ser: Element, theme: PptxTheme): PptxChartSeries {
  const catMap = cachePoints(firstByTag(ser, "c:cat"));
  const valMap = cachePoints(firstByTag(ser, "c:val"));
  const dptColors = dataPointColors(ser, theme);
  const count = Math.max(
    pointCount(firstByTag(ser, "c:cat"), catMap),
    pointCount(firstByTag(ser, "c:val"), valMap),
  );
  const points: PptxChartPoint[] = [];
  for (let i = 0; i < count; i += 1) {
    const raw = Number(valMap.get(i));
    points.push({
      cat: catMap.get(i) ?? "",
      value: Number.isFinite(raw) ? raw : 0,
      colorHex: dptColors.get(i) ?? null,
    });
  }
  return {
    name: cachePoints(firstByTag(ser, "c:tx")).get(0) ?? null,
    colorHex: solidHex(directChildByTag(ser, "c:spPr"), theme),
    points,
  };
}

function legendOf(chart: Element): PptxLegendPos | null {
  const pos = firstByTag(chart, "c:legend")
    ? firstByTag(firstByTag(chart, "c:legend")!, "c:legendPos")?.getAttribute("val")
    : null;
  if (pos === "b" || pos === "t" || pos === "l" || pos === "r") return pos;
  return pos === "tr" ? "r" : pos ? "r" : null;
}

function boolVal(parent: Element | null, tag: string): boolean {
  return (parent ? firstByTag(parent, tag)?.getAttribute("val") : null) === "1";
}

/** 图表标题：仅取显式 c:title（rich a:t 或 strRef）；不做单系列名自动标题（与目标渲染对齐）。 */
function titleOf(chart: Element): string | null {
  const titleEl = firstByTag(chart, "c:title");
  const tx = titleEl ? firstByTag(titleEl, "c:tx") : null;
  if (!tx) return null;
  const runs = tx.getElementsByTagName("a:t");
  let text = "";
  for (let i = 0; i < runs.length; i += 1) text += runs.item(i)?.textContent ?? "";
  if (!text) text = cachePoints(tx).get(0) ?? "";
  return text.trim() ? text : null;
}

/** 取容器（dLbls/legend/chartSpace）直属 c:txPr 的 a:defRPr@sz（hundredths pt）→ pt，缺失返回 fallback。 */
function fontPtOf(container: Element | null, fallbackPt: number): number {
  const txPr = directChildByTag(container, "c:txPr");
  const defRPr = txPr ? txPr.getElementsByTagName("a:defRPr").item(0) : null;
  const sz = intAttr(defRPr, "sz");
  return sz !== null ? sz / 100 : fallbackPt;
}

/** 取容器直属 c:txPr 下 defRPr 的颜色（a:solidFill）。 */
function defRPrColor(container: Element | null, theme: PptxTheme): string | null {
  const txPr = directChildByTag(container, "c:txPr");
  const defRPr = txPr ? txPr.getElementsByTagName("a:defRPr").item(0) : null;
  return colorStyleFromContainer(directChildByTag(defRPr, "a:solidFill"), theme)?.hex ?? null;
}

/** 取容器直属 c:txPr 下 defRPr 的字号（px）；缺失返回 fallback。 */
function defRPrFontPx(container: Element | null, fallbackPx: number): number {
  const txPr = directChildByTag(container, "c:txPr");
  const defRPr = txPr ? txPr.getElementsByTagName("a:defRPr").item(0) : null;
  const sz = intAttr(defRPr, "sz");
  return sz !== null ? (sz / 100) * CHART_PT_TO_PX : fallbackPx;
}

function majorGridColor(plotArea: Element, theme: PptxTheme): string | null {
  const valAxes = plotArea.getElementsByTagName("c:valAx");
  for (let i = 0; i < valAxes.length; i += 1) {
    const ax = valAxes.item(i);
    if (!ax) continue;
    const grid = firstByTag(ax, "c:majorGridlines");
    if (!grid) continue;
    const line = directChildByTag(directChildByTag(grid, "c:spPr"), "a:ln");
    return (
      colorStyleFromContainer(directChildByTag(line, "a:solidFill"), theme)?.hex ?? CHART_GRID_COLOR
    );
  }
  const catAxes = plotArea.getElementsByTagName("c:catAx");
  for (let i = 0; i < catAxes.length; i += 1) {
    const ax = catAxes.item(i);
    if (!ax) continue;
    const grid = firstByTag(ax, "c:majorGridlines");
    if (!grid) continue;
    const line = directChildByTag(directChildByTag(grid, "c:spPr"), "a:ln");
    return (
      colorStyleFromContainer(directChildByTag(line, "a:solidFill"), theme)?.hex ?? CHART_GRID_COLOR
    );
  }
  return null;
}

function parseChartShape(
  graphicFrame: Element,
  chartXml: string,
  ordinal: number,
  theme: PptxTheme,
): PptxChartShape | null {
  const doc = parseXml(chartXml);
  const plotArea = doc.getElementsByTagName("c:plotArea").item(0);
  if (!plotArea) return null;
  const pie = firstByTag(plotArea, "c:pieChart") ?? firstByTag(plotArea, "c:doughnutChart");
  const bar = firstByTag(plotArea, "c:barChart");
  const typeEl = pie ?? bar;
  if (!typeEl) return null;
  const holePct =
    pie?.localName === "doughnutChart"
      ? (intAttr(firstByTag(pie, "c:holeSize"), "val") ?? DEFAULT_DOUGHNUT_HOLE_PCT)
      : 0;

  const serNodes = typeEl.getElementsByTagName("c:ser");
  const series: PptxChartSeries[] = [];
  for (let i = 0; i < serNodes.length; i += 1) {
    const ser = serNodes.item(i);
    if (ser) series.push(parseSeries(ser, theme));
  }
  if (series.length === 0) return null;

  const cNvPr = firstByTag(graphicFrame, "p:cNvPr");
  const shapeId = cNvPr?.getAttribute("id") ?? `chart${ordinal}`;
  const xfrm = firstByTag(graphicFrame, "p:xfrm");
  const off = xfrm ? firstByTag(xfrm, "a:off") : null;
  const ext = xfrm ? firstByTag(xfrm, "a:ext") : null;
  const box = applyGroupTransform(
    resolveGroupTransform(graphicFrame),
    intAttr(off, "x"),
    intAttr(off, "y"),
    intAttr(ext, "cx"),
    intAttr(ext, "cy"),
  );
  const chart = doc.getElementsByTagName("c:chart").item(0);
  const dLbls = firstByTag(typeEl, "c:dLbls");
  const legendEl = chart ? firstByTag(chart, "c:legend") : null;
  const basePt = fontPtOf(doc.documentElement, DEFAULT_CHART_FONT_PT);
  const dataFontPx = fontPtOf(dLbls, basePt) * CHART_PT_TO_PX;
  const legendFontPx = fontPtOf(legendEl, basePt) * CHART_PT_TO_PX;
  const dataColor =
    defRPrColor(dLbls, theme) ?? defRPrColor(doc.documentElement, theme) ?? CHART_LABEL_COLOR;
  const legendColor =
    defRPrColor(legendEl, theme) ?? defRPrColor(doc.documentElement, theme) ?? CHART_LABEL_COLOR;
  const titleEl = chart ? firstByTag(chart, "c:title") : null;
  const titleColor = defRPrColor(titleEl, theme) ?? CHART_TITLE_COLOR;
  const titleFontPx = defRPrFontPx(titleEl, CHART_TITLE_FONT);
  const gridColor = bar && !pie ? majorGridColor(plotArea, theme) : null;

  return {
    shapeId,
    name: cNvPr?.getAttribute("name") ?? "",
    xEmu: box.x,
    yEmu: box.y,
    cxEmu: box.cx,
    cyEmu: box.cy,
    kind: bar && !pie ? "bar" : "pie",
    barDir:
      bar && !pie
        ? ((firstByTag(bar, "c:barDir")?.getAttribute("val") as PptxBarDir) ?? "col")
        : null,
    holePct,
    categories: series[0]?.points.map((p) => p.cat) ?? [],
    series,
    palette: paletteOf(theme),
    title: chart ? titleOf(chart) : null,
    legendPos: chart ? legendOf(chart) : null,
    showValue: boolVal(dLbls, "c:showVal"),
    showPercent: boolVal(dLbls, "c:showPercent"),
    dataFontPx,
    legendFontPx,
    dataColor,
    legendColor,
    titleColor,
    titleFontPx,
    gridColor,
  };
}

/** 解析当前 slide 的所有饼/柱图（graphicFrame[graphicData=chart] → chartN.xml）。 */
export async function parseCharts(
  zip: JSZip,
  slideXml: string,
  slidePart: string,
  theme: PptxTheme,
): Promise<PptxChartShape[]> {
  const rels = await partRelationships(zip, slidePart);
  const doc = parseXml(slideXml);
  const frames = doc.getElementsByTagName("p:graphicFrame");
  const out: PptxChartShape[] = [];
  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames.item(i);
    if (!frame) continue;
    const data = firstByTag(frame, "a:graphicData");
    if (data?.getAttribute("uri") !== CHART_GRAPHIC_DATA_URI) continue;
    const ref = firstByTag(frame, "c:chart");
    const rid = ref?.getAttribute("r:id") ?? ref?.getAttribute("id");
    const part = rid ? rels.get(rid)?.target : undefined;
    const chartXml = part ? await zip.file(part)?.async("string") : undefined;
    if (!chartXml) continue;
    const shape = parseChartShape(frame, chartXml, i, theme);
    if (shape) out.push({ ...shape, order: treeOrderOf(frame) });
  }
  return out;
}
