/**
 * 块号和块 key（设计附录 A.1 / A.2）。与 worker `office-worker/xlsx-session-constants.mjs` 同值。
 * 块号 0 基：br = floor(row / XLSX_BLOCK_ROWS)，bc = floor(col / XLSX_BLOCK_COLS)。
 */
import type { XlsxBlockKey, XlsxRange } from "../../../generated/commands";

export const XLSX_BLOCK_ROWS = 200;
export const XLSX_BLOCK_COLS = 64;
/** 一次 readBlocks 最多取的块数（Rust `XLSX_SESSION_MAX_BLOCKS_PER_READ`）。 */
export const XLSX_MAX_BLOCKS_PER_READ = 8;

const KEY_SEPARATOR = ":";

export function blockKeyOf(sheetId: string, row: number, col: number): XlsxBlockKey {
  return { sheetId, br: Math.floor(row / XLSX_BLOCK_ROWS), bc: Math.floor(col / XLSX_BLOCK_COLS) };
}

/** Map 用的字符串 key：`${sheetId}:${br}:${bc}`（worker 派生缓存同一写法）。 */
export function blockKeyString(key: XlsxBlockKey): string {
  return [key.sheetId, key.br, key.bc].join(KEY_SEPARATOR);
}

export function sameBlockKey(a: XlsxBlockKey, b: XlsxBlockKey): boolean {
  return a.sheetId === b.sheetId && a.br === b.br && a.bc === b.bc;
}

/** 覆盖 range（0 基闭区间）的所有块，按行优先。 */
export function blockKeysForRange(sheetId: string, range: XlsxRange): XlsxBlockKey[] {
  const keys: XlsxBlockKey[] = [];
  const br0 = Math.floor(range.r0 / XLSX_BLOCK_ROWS);
  const br1 = Math.floor(range.r1 / XLSX_BLOCK_ROWS);
  const bc0 = Math.floor(range.c0 / XLSX_BLOCK_COLS);
  const bc1 = Math.floor(range.c1 / XLSX_BLOCK_COLS);
  for (let br = br0; br <= br1; br += 1) {
    for (let bc = bc0; bc <= bc1; bc += 1) keys.push({ sheetId, br, bc });
  }
  return keys;
}
