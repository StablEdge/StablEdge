/**
 * 批 1 的会话对象 ↔ 草稿覆盖层（附录 A.1b）。
 *
 * 坐标：会话协议和 sheetData 行列都是 0 基；草稿内部行号 1 基（和 A1 地址、公式引擎一致）。
 * 行号换算只在本文件和 xlsx-draft-recalc 的补丁输出里做。
 *
 * - createSessionAdapter：草稿读文件内容用（baseCell / computedCell 不含草稿，所以这里不经过挂点）。
 *   sheetData 按表缓存，避免每读一格都查一次会话。
 *   extras 可选：encode(sheetId, base)（批 1 的 encodeCell，给处理器 readCell 用）、date1904()（工作簿日期系统）。
 * - overlayCellOf / overlayRowsOf：挂点实现，返回 BaseCell 形状的原值，编码由批 1 统一做。
 * - overlayExtentOf：挂点 overlayExtent，草稿格的最后行列下标（0 基），sheetData 拿它扩用到的范围。
 */

import { toBaseCell } from "./xlsx-draft-recalc.mjs";

export function createSessionAdapter(session, sheetData, extras = {}) {
  const cache = new Map();
  const dataOf = (sheetId) => {
    let data = cache.get(sheetId);
    if (!data) cache.set(sheetId, (data = sheetData(session, sheetId)));
    return data;
  };
  return {
    sheets: () => session.sheets.map((sheet) => ({ sheetId: String(sheet.sheetId), name: sheet.name })),
    baseCell: (sheetId, r, c) => dataOf(sheetId).baseCell(r - 1, c),
    /** 公式引擎取值用：文件里没缓存值的公式已现算（U-13）；baseCell 仍是文件原样。 */
    computedCell: (sheetId, r, c) => dataOf(sheetId).computedCell(r - 1, c),
    /** sheetData.maxRow 是最后一行的 0 基下标；转成 1 基行号。 */
    maxRow: (sheetId) => dataOf(sheetId).maxRow + 1,
    forEachFormula: (sheetId, cb) => dataOf(sheetId).forEachFormula((r, c, formula) => cb(r + 1, c, formula)),
    ...extras,
  };
}

/** 挂点 overlayCell：undefined = 没有覆盖；null = 清空且没有样式；否则 BaseCell。行列 0 基。 */
export function overlayCellOf(draft, sheetId, r, c) {
  if (!draft) return undefined;
  const cell = draft.cell(String(sheetId), r + 1, c);
  return cell === undefined ? undefined : toBaseCell(cell);
}

/** 挂点 overlayRows：只在草稿里有、文件里没有的格子，`[{ r, cells: [{ c, ...BaseCell }] }]`，行列 0 基。 */
export function overlayRowsOf(draft, sheetId, r0, r1, c0, c1) {
  if (!draft) return [];
  return draft.extraRows(String(sheetId), r0 + 1, r1 + 1, c0, c1).map((row) => ({
    r: row.r - 1,
    cells: row.cells.map((cell) => ({ c: cell.c, ...toBaseCell(cell) })),
  }));
}

/**
 * 挂点 overlayExtent：草稿里所有格的最后行列下标（0 基、闭区间），没有草稿格返回 null。
 * 改回和文件一样的格已从草稿去掉，不算；清空的格仍算（文件里本来就有它）。
 */
export function overlayExtentOf(draft, sheetId) {
  const rows = draft?.editRows.get(String(sheetId));
  if (!rows) return null;
  let maxRow = -1;
  let maxCol = -1;
  for (const [r, cols] of rows) {
    if (cols.size === 0) continue;
    maxRow = Math.max(maxRow, r - 1);
    for (const c of cols) maxCol = Math.max(maxCol, c);
  }
  return maxRow < 0 ? null : { maxRow, maxCol };
}
