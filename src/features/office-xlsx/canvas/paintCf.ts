/**
 * 条件格式绘制（0.4.5.x）：块里的 cf 命中（worker 已逐格判定，见 data/blockCf.ts）画到内容画布上。
 * - withCf(src, cf, palette)：包一层绘制源。命中 dxf / 色阶 fill 的格换成合成样式（负样式号，只在这一帧有效）：
 *   底色走原有的格子填充（同样盖掉网格线、合并区同口径，高对比时 drawCellFills=false 不画），
 *   dxf 的字色、粗体、斜体走原有的文字绘制。dxf 底色优先于色阶。没有内容的格命中时补一个空格子。
 * - 数据条作为 drawCells 的 underlay：边框之后、文字之前，靠格子左侧，长度 = ratio × 格宽（去掉两侧留边），
 *   颜色用文件里的，往右渐隐（照 Excel 默认的渐变数据条）。高对比时 drawDataBars=false 不画。
 */
import type {
  XlsxCellStyle,
  XlsxCfBar,
  XlsxCfHit,
  XlsxDxfStyle,
} from "../../../generated/commands";
import { BLOCK_PENDING } from "../data/blockCacheTypes";
import type { XlsxCfLookup } from "../data/blockCf";
import type { XlsxCanvasPalette } from "./canvasTheme";
import type { XlsxDrawSource } from "./drawCells";
import { toPaneRect, type XlsxPaneView, type XlsxViewport } from "./viewport";

/** 数据条上下、左右留边（CSS 像素，随缩放）。 */
export const XLSX_CF_BAR_INSET_Y_PX = 2;
export const XLSX_CF_BAR_INSET_X_PX = 2;
/** 渐变右端在数据条颜色后面加的透明度（#RRGGBBAA 的 AA）。 */
const BAR_FADE_ALPHA_HEX = "33";
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
/**
 * 文件没写字色（Excel 的“自动”）而条件格式给了底色时，按底色亮度取黑 / 白字：
 * 深色主题的默认字色是浅灰，压在色阶的浅色底上看不清。
 */
const AUTO_TEXT_ON_LIGHT = "#000000";
const AUTO_TEXT_ON_DARK = "#FFFFFF";
const LIGHT_LUMINANCE_MIN = 0.5;
const LUMA_WEIGHTS = [0.2126, 0.7152, 0.0722] as const;
const HEX_RADIX = 16;
const CHANNEL_MAX = 255;

/** #RRGGBB 底色上的自动字色；认不出给 null。 */
export function autoTextColor(background: string | null): string | null {
  if (!background || !HEX_COLOR_RE.test(background)) return null;
  const luminance = LUMA_WEIGHTS.reduce((sum, weight, i) => {
    const channel = parseInt(background.slice(1 + i * 2, 3 + i * 2), HEX_RADIX);
    return sum + (weight * channel) / CHANNEL_MAX;
  }, 0);
  return luminance >= LIGHT_LUMINANCE_MIN ? AUTO_TEXT_ON_LIGHT : AUTO_TEXT_ON_DARK;
}

/** 文件样式 + dxf + 色阶底色 → 合成样式；dxf 里没写的项沿用文件样式，都没写字色时按条件格式底色取自动字色。 */
export function mergeCfStyle(
  base: XlsxCellStyle,
  dxf: XlsxDxfStyle | undefined,
  fill: string | null,
): XlsxCellStyle {
  const cfBackground = dxf?.backgroundColor ?? fill;
  return {
    ...base,
    backgroundColor: cfBackground ?? base.backgroundColor,
    color: dxf?.color ?? base.color ?? autoTextColor(cfBackground),
    bold: dxf?.bold ?? base.bold,
    italic: dxf?.italic ?? base.italic,
  };
}

function changesStyle(hit: XlsxCfHit | null): hit is XlsxCfHit {
  return Boolean(hit && (hit.dxf != null || hit.fill));
}

function barFill(
  ctx: CanvasRenderingContext2D,
  color: string,
  x: number,
  width: number,
): string | CanvasGradient {
  if (!HEX_COLOR_RE.test(color)) return color;
  const gradient = ctx.createLinearGradient(x, 0, x + width, 0);
  gradient.addColorStop(0, color);
  gradient.addColorStop(1, `${color}${BAR_FADE_ALPHA_HEX}`);
  return gradient;
}

function paintBar(
  ctx: CanvasRenderingContext2D,
  rect: { x: number; y: number; w: number; h: number },
  bar: XlsxCfBar,
  zoom: number,
): void {
  const insetX = XLSX_CF_BAR_INSET_X_PX * zoom;
  const insetY = XLSX_CF_BAR_INSET_Y_PX * zoom;
  const ratio = Math.min(1, Math.max(0, bar.ratio));
  const width = Math.max(0, rect.w - insetX * 2) * ratio;
  const height = Math.max(0, rect.h - insetY * 2);
  if (width <= 0 || height <= 0) return;
  const x = rect.x + insetX;
  ctx.fillStyle = barFill(ctx, bar.color, x, width);
  ctx.fillRect(x, rect.y + insetY, width, height);
}

/** 一个窗格里的数据条（合并区只在左上格画、占整个合并区）。 */
export function paintDataBars(
  ctx: CanvasRenderingContext2D,
  view: XlsxViewport,
  pane: XlsxPaneView,
  cf: XlsxCfLookup,
): void {
  const g = view.geometry;
  for (let r = pane.rows.r0; r <= pane.rows.r1; r += 1) {
    if (g.isRowHidden(r)) continue;
    for (let c = pane.cols.c0; c <= pane.cols.c1; c += 1) {
      if (g.isColHidden(c)) continue;
      const merge = g.mergeAt(r, c);
      if (merge && (merge.r0 !== r || merge.c0 !== c)) continue;
      const bar = cf.hitAt(r, c)?.bar;
      if (!bar) continue;
      paintBar(
        ctx,
        toPaneRect(view, pane, merge ?? { r0: r, r1: r, c0: c, c1: c }),
        bar,
        view.zoom,
      );
    }
  }
}

/** 给 drawCells 的绘制源套上条件格式（每帧调一次，合成样式表只活这一帧）。 */
export function withCf(
  src: XlsxDrawSource,
  cf: XlsxCfLookup,
  palette: XlsxCanvasPalette,
): XlsxDrawSource {
  const merged: XlsxCellStyle[] = [];
  const ids = new Map<string, number>();
  const styleIdFor = (base: number, hit: XlsxCfHit): number => {
    const key = `${base}|${hit.dxf ?? ""}|${hit.fill ?? ""}`;
    let id = ids.get(key);
    if (id === undefined) {
      const dxf = hit.dxf == null ? undefined : cf.dxfs[hit.dxf];
      merged.push(mergeCfStyle(src.style(base), dxf, hit.fill ?? null));
      id = -merged.length;
      ids.set(key, id);
    }
    return id;
  };
  return {
    ...src,
    cell(row, col) {
      const read = src.cell(row, col);
      if (read === BLOCK_PENDING) return read;
      const hit = cf.hitAt(row, col);
      if (!changesStyle(hit)) return read;
      const cell = read ?? { c: col, s: 0, t: "s", v: "" };
      return { ...cell, s: styleIdFor(cell.s, hit) };
    },
    style: (styleId) => (styleId < 0 ? merged[-styleId - 1] : src.style(styleId)),
    underlay: palette.drawDataBars
      ? (ctx, view, pane) => paintDataBars(ctx, view, pane, cf)
      : src.underlay,
  };
}
