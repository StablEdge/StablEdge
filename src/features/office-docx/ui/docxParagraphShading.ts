import type { CSSProperties } from "react";
import { colorValue } from "./docxRenderStyles";

/** 段后距用几层阴影铺：每层最多下移这么多（磅），比任何一行都矮，层与层、层与段落之间不留缝。 */
const AFTER_STEP_PT = 4;
const MAX_AFTER_LAYERS = 24;
const TWIPS_PER_PT = 20;

/**
 * 段落底纹（w:pPr/w:shd 的填充色）：WPS 从段前距之后画到段后距的底，左右在缩进（含段落边框）之间。
 * 段落盒本身用背景色铺满；段后距是 margin，背景画不到，用向下平移的同色外阴影补上——
 * 只画不占位，排版、断行、分页的量法都不变。没有底纹时返回 undefined。
 */
export function paragraphShadingStyle(
  shadingColor: string | null | undefined,
  afterTwips: number | null | undefined,
): CSSProperties | undefined {
  const color = colorValue(shadingColor);
  if (!color) return undefined;
  return { backgroundColor: color, boxShadow: afterShadow(afterTwips, color) };
}

/** 只补段后距的那段（跨页段落末片的裁剪窗口用：段落盒自己的背景已由窗口里的段落画出）。 */
export function afterShadow(afterTwips: number | null | undefined, color: string | undefined) {
  const afterPt = Math.max(0, (afterTwips ?? 0) / TWIPS_PER_PT);
  if (!color || afterPt <= 0) return undefined;
  const layers = Math.min(MAX_AFTER_LAYERS, Math.ceil(afterPt / AFTER_STEP_PT));
  return Array.from({ length: layers }, (_, index) => {
    const offset = Math.round(((afterPt * (index + 1)) / layers) * 100) / 100;
    return `0 ${offset}pt 0 0 ${color}`;
  }).join(", ");
}
