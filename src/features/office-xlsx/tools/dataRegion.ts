/**
 * 「连续数据区」（Excel 的 CurrentRegion）：只选了一格就排序时自动扩到它（稿 9）。
 * 从起点向四周扩，只要外圈一行 / 一列里（含对角相邻的一格）有非空格就继续扩。
 * 只看已加载的块：isFilled 对没加载的格返回 false，大表不扫全表。
 */
import type { XlsxRange } from "../../../generated/commands";

/** 一次最多扩多少轮，防止病态数据卡住界面。 */
const MAX_GROW_STEPS = 10_000;

export function currentRegion(
  start: { row: number; col: number },
  isFilled: (row: number, col: number) => boolean,
  bounds: { rowCount: number; colCount: number },
): XlsxRange {
  const box: XlsxRange = { r0: start.row, c0: start.col, r1: start.row, c1: start.col };
  const lastRow = bounds.rowCount - 1;
  const lastCol = bounds.colCount - 1;
  const rowHas = (r: number, c0: number, c1: number) => {
    for (let c = Math.max(0, c0); c <= Math.min(lastCol, c1); c += 1) {
      if (isFilled(r, c)) return true;
    }
    return false;
  };
  const colHas = (c: number, r0: number, r1: number) => {
    for (let r = Math.max(0, r0); r <= Math.min(lastRow, r1); r += 1) {
      if (isFilled(r, c)) return true;
    }
    return false;
  };
  for (let step = 0; step < MAX_GROW_STEPS; step += 1) {
    let grew = false;
    if (box.r0 > 0 && rowHas(box.r0 - 1, box.c0 - 1, box.c1 + 1)) {
      box.r0 -= 1;
      grew = true;
    }
    if (box.r1 < lastRow && rowHas(box.r1 + 1, box.c0 - 1, box.c1 + 1)) {
      box.r1 += 1;
      grew = true;
    }
    if (box.c0 > 0 && colHas(box.c0 - 1, box.r0 - 1, box.r1 + 1)) {
      box.c0 -= 1;
      grew = true;
    }
    if (box.c1 < lastCol && colHas(box.c1 + 1, box.r0 - 1, box.r1 + 1)) {
      box.c1 += 1;
      grew = true;
    }
    if (!grew) break;
  }
  return box;
}
