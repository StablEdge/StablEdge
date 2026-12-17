/** 草稿覆盖层单测用的内存会话：不碰 zip，按 `{ 表名: { A1: { v, t, f, s } } }` 造文件内容。 */

import { XlsxDraft } from "./xlsx-draft.mjs";
import { splitCellRef } from "./xlsx-xml.mjs";

export function memoryAdapter(sheets) {
  const list = Object.keys(sheets).map((name, index) => ({ sheetId: String(index + 1), name }));
  const cells = new Map();
  for (const { sheetId, name } of list) {
    const byKey = new Map();
    for (const [ref, cell] of Object.entries(sheets[name])) {
      const at = splitCellRef(ref);
      byKey.set(`${at.row}:${at.col}`, { v: "", t: "", f: null, s: 0, ...cell });
    }
    cells.set(sheetId, byKey);
  }
  return {
    sheets: () => list,
    baseCell: (sheetId, r, c) => cells.get(sheetId)?.get(`${r}:${c}`) ?? null,
    maxRow: (sheetId) => {
      let max = 0;
      for (const key of cells.get(sheetId)?.keys() ?? []) max = Math.max(max, Number(key.split(":")[0]));
      return max;
    },
    forEachFormula: (sheetId, cb) => {
      for (const [key, cell] of cells.get(sheetId) ?? []) {
        const [r, c] = key.split(":").map(Number);
        if (cell.f) cb(r, c, cell.f);
      }
    },
  };
}

export function memorySession(sheets) {
  const adapter = memoryAdapter(sheets);
  return { session: { id: "s1", rev: 0 }, draft: new XlsxDraft(adapter), adapter };
}

/** 测试用的会话视图：块 200 × 64，编码原样透传（真实编码在批 1 的 encodeCell）。 */
export const TEST_VIEW = Object.freeze({
  blockRows: 200,
  blockCols: 64,
  encode: (sheetId, base) => ({ s: base.s, t: base.t, v: base.v, ...(base.f ? { f: base.f } : {}) }),
});

/** A1 → { sheetId, br, bc }（块 200 × 64）。 */
export function blockOfRef(sheetId, ref) {
  const at = splitCellRef(ref);
  return { sheetId, br: Math.floor((at.row - 1) / 200), bc: Math.floor(at.col / 64) };
}

export function rangeOp(sheetId, range, values) {
  return { kind: "xlsx_set_range_values", sheet_id: sheetId, range, values };
}

/** 补丁列表（r 是 0 基）→ Map<"A1", 补丁>（只看一张表）。 */
export function patchMap(patches, sheetId, columnLabel) {
  const map = new Map();
  for (const patch of patches) {
    if (patch.sheetId === sheetId) map.set(`${columnLabel(patch.c)}${patch.r + 1}`, patch);
  }
  return map;
}
