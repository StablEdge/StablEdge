/**
 * 格内文字的排版（设计 §3.5）：字体串、默认对齐、自动换行、数字放不下时显示 ###（照 Excel）。
 * 字号单位：样式里是磅，画布上用 CSS 像素 × 缩放。
 */
import type { XlsxBlockCell, XlsxCellStyle, XlsxDefaultFont } from "../../../generated/commands";
import { splitWrapTokens } from "../../../shared/text/splitWrapTokens";

const PX_PER_PT = 96 / 72;
/** 格内左右留白（逻辑像素，照 Excel 约 2px）。 */
export const XLSX_CELL_PADDING_X = 3;
/** 行距 = 字号 × 这个倍数。 */
export const XLSX_LINE_HEIGHT_RATIO = 1.25;
const OVERFLOW_MARK = "#";
/** 量字缓存上限（条），超了整个清掉。 */
const MEASURE_CACHE_LIMIT = 20_000;

export type XlsxHAlign = "left" | "center" | "right";
export type XlsxVAlign = "top" | "middle" | "bottom";

export function fontPx(style: XlsxCellStyle, base: XlsxDefaultFont, zoom: number): number {
  return (style.fontSize ?? base.sizePt) * PX_PER_PT * zoom;
}

export function fontString(style: XlsxCellStyle, base: XlsxDefaultFont, zoom: number): string {
  const family = style.fontFamily ?? base.family;
  const weight = style.bold ? "bold " : "";
  const slant = style.italic ? "italic " : "";
  return `${slant}${weight}${fontPx(style, base, zoom).toFixed(2)}px "${family}", sans-serif`;
}

const NUMERIC_TYPES = new Set<XlsxBlockCell["t"]>(["n", "d"]);
const CENTER_TYPES = new Set<XlsxBlockCell["t"]>(["b", "e"]);

/** 文件没写对齐时：数字 / 日期靠右，布尔 / 错误居中，其余靠左。 */
export function horizontalAlign(cell: XlsxBlockCell, style: XlsxCellStyle): XlsxHAlign {
  const h = style.horizontalAlign;
  if (h === "center" || h === "centerContinuous" || h === "distributed") return "center";
  if (h === "right") return "right";
  if (h === "left" || h === "fill" || h === "justify") return "left";
  if (NUMERIC_TYPES.has(cell.t)) return "right";
  return CENTER_TYPES.has(cell.t) ? "center" : "left";
}

export function verticalAlign(style: XlsxCellStyle): XlsxVAlign {
  const v = style.verticalAlign;
  if (v === "top") return "top";
  if (v === "center" || v === "distributed" || v === "justify") return "middle";
  return "bottom";
}

export function isNumericCell(cell: XlsxBlockCell): boolean {
  return NUMERIC_TYPES.has(cell.t);
}

const measureCache = new Map<string, number>();

export function measure(ctx: CanvasRenderingContext2D, text: string): number {
  const key = `${ctx.font}\u0000${text}`;
  let width = measureCache.get(key);
  if (width === undefined) {
    if (measureCache.size >= MEASURE_CACHE_LIMIT) measureCache.clear();
    width = ctx.measureText(text).width;
    measureCache.set(key, width);
  }
  return width;
}

/** 数字放不下时整格显示 #（照 Excel）。 */
export function fitNumber(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (measure(ctx, text) <= width) return text;
  const mark = measure(ctx, OVERFLOW_MARK);
  return mark > 0 ? OVERFLOW_MARK.repeat(Math.max(1, Math.floor(width / mark))) : OVERFLOW_MARK;
}

/** 自动换行：先按空白断词，单词比格子还宽再按字断；显式换行符照断。 */
export function wrapLines(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = "";
    // 不用 split(/(?<=\s)|…/u)：macOS 12 自带 WebKit 15.x 不支持正则 lookbehind（mac 分支 §34）。
    for (const token of splitWrapTokens(paragraph)) {
      const next = line + token;
      if (measure(ctx, next) <= width || line === "") {
        line = next;
        continue;
      }
      lines.push(line.trimEnd());
      line = token.trimStart();
    }
    while (line && measure(ctx, line) > width && line.length > 1) {
      let cut = line.length - 1;
      while (cut > 1 && measure(ctx, line.slice(0, cut)) > width) cut -= 1;
      lines.push(line.slice(0, cut));
      line = line.slice(cut);
    }
    lines.push(line);
  }
  return lines;
}
