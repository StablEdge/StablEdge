/**
 * 条件格式渲染：数据条（dataBar）与色阶（colorScale）。
 *
 * worker 只给出区间与颜色，数值分布（min / 中位数 / max）在前端按当前
 * 单元格值计算，与 Excel 的 min/percentile-50/max cfvo 缺省语义一致。
 */
import {
  cellRef,
  parseCellRef,
  type XlsxConditionalFormat,
  type XlsxSheet,
} from "../model/xlsxModel";
import type { CSSProperties } from "react";

interface RangeBox {
  minRow: number;
  maxRow: number;
  minCol: number;
  maxCol: number;
}

function parseSqref(sqref: string): RangeBox[] {
  const boxes: RangeBox[] = [];
  for (const part of sqref.split(/\s+/)) {
    if (!part) continue;
    const [startRaw, endRaw] = part.split(":");
    const start = startRaw ? parseCellRef(startRaw) : null;
    const end = endRaw ? parseCellRef(endRaw) : start;
    if (!start || !end) continue;
    boxes.push({
      minRow: Math.min(start.rowIndex, end.rowIndex),
      maxRow: Math.max(start.rowIndex, end.rowIndex),
      minCol: Math.min(start.colIndex, end.colIndex),
      maxCol: Math.max(start.colIndex, end.colIndex),
    });
  }
  return boxes;
}

function hexToRgb(hex: string): [number, number, number] | null {
  const match = hex.match(/^#([0-9a-fA-F]{6})$/);
  if (!match) return null;
  const value = Number.parseInt(match[1]!, 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function mixColors(from: string, to: string, t: number): string {
  const a = hexToRgb(from);
  const b = hexToRgb(to);
  if (!a || !b) return from;
  const channel = (i: number) => Math.round(a[i]! + (b[i]! - a[i]!) * t);
  return `rgb(${channel(0)}, ${channel(1)}, ${channel(2)})`;
}

/** 2~3 色色阶：t ∈ [0,1]（0.5 为中位数锚点）。 */
export function colorScaleColor(colors: string[], t: number): string | null {
  if (colors.length < 2) return null;
  const clamped = Math.min(1, Math.max(0, t));
  if (colors.length === 2) return mixColors(colors[0]!, colors[1]!, clamped);
  return clamped <= 0.5
    ? mixColors(colors[0]!, colors[1]!, clamped * 2)
    : mixColors(colors[1]!, colors[2]!, (clamped - 0.5) * 2);
}

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

/** cell_style 规则：worker 已逐格判定，直接给命中单元格套 dxf 样式。 */
function applyCellStyleRule(rule: XlsxConditionalFormat, out: Map<string, CSSProperties>): void {
  const dxf = rule.dxf;
  if (!dxf) return;
  for (const ref of rule.refs ?? []) {
    const key = ref.toUpperCase();
    out.set(key, {
      ...out.get(key),
      ...(dxf.backgroundColor ? { backgroundColor: dxf.backgroundColor } : {}),
      ...(dxf.color ? { color: dxf.color } : {}),
      ...(dxf.bold ? { fontWeight: 700 } : {}),
      ...(dxf.italic ? { fontStyle: "italic" } : {}),
    });
  }
}

function applyRule(
  rule: XlsxConditionalFormat,
  values: Map<string, string>,
  out: Map<string, CSSProperties>,
): void {
  if (rule.kind === "cell_style") {
    applyCellStyleRule(rule, out);
    return;
  }
  for (const box of parseSqref(rule.sqref)) {
    const entries: Array<{ ref: string; num: number }> = [];
    for (let row = box.minRow; row <= box.maxRow; row += 1) {
      for (let col = box.minCol; col <= box.maxCol; col += 1) {
        const ref = cellRef(row, col);
        const raw = (values.get(ref) ?? "").trim();
        const num = Number(raw);
        if (raw !== "" && Number.isFinite(num)) entries.push({ ref, num });
      }
    }
    if (entries.length === 0) continue;
    const sorted = entries.map((e) => e.num).sort((a, b) => a - b);
    const min = sorted[0]!;
    const max = sorted[sorted.length - 1]!;
    const mid = median(sorted);
    for (const { ref, num } of entries) {
      if (rule.kind === "data_bar" && rule.color) {
        const pct = max === min ? 100 : ((num - min) / (max - min)) * 90 + 10;
        out.set(ref, {
          ...out.get(ref),
          backgroundImage: `linear-gradient(to right, ${rule.color}59 0%, ${rule.color}59 ${pct}%, transparent ${pct}%)`,
        });
      } else if (rule.kind === "color_scale" && (rule.colors?.length ?? 0) >= 2) {
        const t =
          max === min
            ? 0.5
            : num <= mid
              ? mid === min
                ? 0.5
                : ((num - min) / (mid - min)) * 0.5
              : 0.5 + ((num - mid) / (max === mid ? 1 : max - mid)) * 0.5;
        const color = colorScaleColor(rule.colors!, t);
        if (color) out.set(ref, { ...out.get(ref), backgroundColor: color, color: "#1f2328" });
      }
    }
  }
}

/**
 * 计算整表条件格式样式：ref → CSSProperties。
 * 数据条走 backgroundImage（保留单元格底色），色阶直接覆盖 backgroundColor。
 */
export function conditionalStyleMap(
  sheet: XlsxSheet,
  values: Map<string, string>,
): Map<string, CSSProperties> {
  const out = new Map<string, CSSProperties>();
  for (const rule of sheet.conditionalFormats ?? []) {
    applyRule(rule, values, out);
  }
  return out;
}
