/**
 * 列宽、行高的单位换算（稿 4、5）。布局里都是 100% 缩放的 CSS 像素（附录 A.0）；
 * op 里列宽是 Excel 字符宽、行高是磅。
 * 列宽按 Excel 的口径：像素 = 字符数 × 最大数字宽 + 5（边距），默认字体最大数字宽取 7 像素。
 */

export const XLSX_MAX_DIGIT_WIDTH_PX = 7;
const COL_PADDING_PX = 5;
export const XLSX_COL_WIDTH_MAX_CHARS = 255;
export const XLSX_ROW_HEIGHT_MAX_PT = 409;
const PX_PER_PT = 96 / 72;

/** 像素 → 字符宽，保留两位小数（Excel 显示口径）；不足边距算 0。 */
export function colPxToChars(px: number): number {
  if (px <= COL_PADDING_PX) return 0;
  const chars = (px - COL_PADDING_PX) / XLSX_MAX_DIGIT_WIDTH_PX;
  return Math.min(XLSX_COL_WIDTH_MAX_CHARS, Math.round(chars * 100) / 100);
}

export function colCharsToPx(chars: number): number {
  if (chars <= 0) return 0;
  return Math.round(chars * XLSX_MAX_DIGIT_WIDTH_PX + COL_PADDING_PX);
}

/** 像素 → 磅，保留两位小数，夹在 Excel 上限内。 */
export function rowPxToPt(px: number): number {
  if (px <= 0) return 0;
  return Math.min(XLSX_ROW_HEIGHT_MAX_PT, Math.round((px / PX_PER_PT) * 100) / 100);
}

export function rowPtToPx(pt: number): number {
  if (pt <= 0) return 0;
  return Math.round(pt * PX_PER_PT);
}

/** 浮层输入框里的数字：空、非数字、超范围都不合法（返回 null）。 */
export function parseSizeInput(text: string, max: number): number | null {
  const trimmed = text.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value >= 0 && value <= max ? value : null;
}
