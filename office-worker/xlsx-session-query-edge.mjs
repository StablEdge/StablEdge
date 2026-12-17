/**
 * query kind "edge"（设计附录 A.1b，批 1）：Ctrl+方向键的数据边界，照 Excel：
 *   当前格有值且下一格也有值 → 走到这段连续有值的最后一格；
 *   否则 → 走到这个方向上下一个有值的格；后面都没值 → 走到表格边界（前端再夹到网格范围）。
 * 「有值」= 显示值非空或有公式（只有样式的格不算）。竖向按块分段往下读，碰到结论就停。
 * query = { sheetId, row, col, dir }，结果 { row, col }。
 */

import { registerQueryKind } from "./xlsx-session-query.mjs";
import { readRange, sheetData } from "./xlsx-session-sheet.mjs";

/** Excel 的最后一行 / 列（0 基）。 */
const EXCEL_LAST_ROW = 1048575;
const EXCEL_LAST_COL = 16383;
/** 竖向每次读这么多行。 */
const SCAN_CHUNK_ROWS = 2000;

function hasValue(cell) {
  return cell.v !== "" || Boolean(cell.f);
}

/** 横向：一次读整行，按方向给出有值的列号。 */
function* rowHits(session, sheetId, row, col, forward, maxCol) {
  if (maxCol < 0) return;
  const cells = readRange(session, sheetId, { r0: row, r1: row, c0: 0, c1: maxCol })[0]?.cells ?? [];
  const hits = cells.filter(hasValue).map((cell) => cell.c);
  if (forward) yield* hits.filter((c) => c > col);
  else yield* hits.filter((c) => c < col).reverse();
}

/** 竖向：按块分段读这一列，按方向给出有值的行号。 */
function* colHits(session, sheetId, row, col, forward, maxRow) {
  const hitsIn = (r0, r1) =>
    readRange(session, sheetId, { r0, r1, c0: col, c1: col })
      .filter((item) => item.cells.some(hasValue))
      .map((item) => item.r);
  if (forward) {
    for (let r0 = row + 1; r0 <= maxRow; r0 += SCAN_CHUNK_ROWS) yield* hitsIn(r0, Math.min(maxRow, r0 + SCAN_CHUNK_ROWS - 1));
    return;
  }
  for (let r1 = Math.min(row - 1, maxRow); r1 >= 0; r1 -= SCAN_CHUNK_ROWS) {
    yield* hitsIn(Math.max(0, r1 - SCAN_CHUNK_ROWS + 1), r1).reverse();
  }
}

function edge(session, query) {
  const { sheetId, row, col, dir } = query;
  const data = sheetData(session, sheetId);
  const vertical = dir === "up" || dir === "down";
  const forward = dir === "down" || dir === "right";
  const step = forward ? 1 : -1;
  const here = vertical ? row : col;
  const bound = forward ? (vertical ? EXCEL_LAST_ROW : EXCEL_LAST_COL) : 0;
  const at = (index) => (vertical ? { row: index, col } : { row, col: index });
  const hits = vertical
    ? colHits(session, sheetId, row, col, forward, data.maxRow)
    : rowHits(session, sheetId, row, col, forward, data.maxCol);
  // 当前格也经 readRange 读（含草稿），和扫到的格同一口径
  const current = readRange(session, sheetId, { r0: row, r1: row, c0: col, c1: col })[0]?.cells[0];
  const first = hits.next();
  if (first.done) return at(bound);
  if (current && hasValue(current) && first.value === here + step) {
    let last = first.value;
    for (const index of hits) {
      if (index !== last + step) break;
      last = index;
    }
    return at(last);
  }
  return at(first.value);
}

registerQueryKind("edge", edge);
